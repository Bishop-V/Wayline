import { addProtocol, setWorkerUrl } from 'maplibre-gl';
import type { AddProtocolAction } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import { Basemap } from './offline-map';
import { basemapArchive, onlineBasemap } from './region';
import { sparseProtocol } from './sparse-basemap';

let registered = false;

/** Registers MapLibre's worker URL and PMTiles protocol once for both the main map and the photo inset. */
export function ensurePmtilesProtocol() {
  if (registered) return;
  registered = true;
  setWorkerUrl(workerUrl);
  const protocol = new Protocol();
  protocol.add(new Basemap(basemapArchive));
  addProtocol('pmtiles', onlineBasemap?.wrap ? sparseProtocol(protocol.tilev4 as AddProtocolAction, basemapArchive) : protocol.tile);
}
