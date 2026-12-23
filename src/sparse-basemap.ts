// A basemap cut to a continent holds no tiles for the rest of the world, which left blank bands beside it when zoomed
// out. Where a tile is missing, the map draws that part of the nearest tile above it instead: coarser, but not blank.
import { AJAXError } from 'maplibre-gl';
import type { AddProtocolAction } from 'maplibre-gl';

/** Wraps the PMTiles protocol so MapLibre asks for tiles anywhere and fills in the ones that `archive` doesn't hold. */
export function sparseProtocol(tile: AddProtocolAction, archive: string): AddProtocolAction {
  const base = 'pmtiles://' + archive;
  return async (request, controller) => {
    const response = await tile(request, controller);
    if (request.url !== base && !request.url.startsWith(base + '/')) return response;
    if (request.type === 'json') {
      return { ...response, data: { ...response.data as object, bounds: [-180, -85.051129, 180, 85.051129], sparse: true } };
    }
    if (!(response.data as ArrayBufferView | null)?.byteLength) throw new AJAXError(404, 'Not in the basemap', request.url, new Blob());
    return response;
  };
}
