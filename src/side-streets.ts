// Side streets at city zoom, as thin pale lines, one zoom before the basemap has them. The server's `data sync`
// builds the archive from its basemap (the `side-streets` stage); without it the map is as before.
import type { LineLayerSpecification } from 'maplibre-gl';
import { roadBands } from './map-detail';

export const sideStreetsSource = 'side-streets';

/** The layer, which hands over to the basemap's own streets at their first zoom. */
export function sideStreetsLayer(color: string): LineLayerSpecification {
  const from = roadBands.local.zoom - 1;
  return {
    id: 'side_streets', type: 'line', source: sideStreetsSource, 'source-layer': 'roads',
    minzoom: from, maxzoom: roadBands.local.zoom,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': color, 'line-width': 0.5, 'line-opacity': ['interpolate', ['linear'], ['zoom'], from, 0, from + 0.3, 1] },
  };
}
