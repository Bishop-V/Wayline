import type { ExpressionSpecification, LayerSpecification, VectorSourceSpecification } from 'maplibre-gl';
import { footpathWidthBand } from './map-detail';
import type { mapPalette } from './map-palette';
import { asset } from './region';

/**
 * Streets, sidewalks, lowered kerbs and crosswalks as finished shapes, worked out by the server from whole streets
 * (server/crates/wayline-streets). The map only gives them colours: it moves, cuts and joins nothing. No two of the
 * areas overlap, so their order can't change how a street looks.
 */
export const streetTilesSource = 'streets';
/** Built with WAYLINE_STREET_TILES=server, for a server that has them. */
export const streetTiles = import.meta.env.WAYLINE_STREET_TILES === true;
/** Lines give way to shapes here, where the basemap's street widths become true to the ground. */
export const streetTilesZoom = 17;

export function streetTilesSpec(): VectorSourceSpecification {
  return { type: 'vector', tiles: [asset('streets/16/').replace(/16\/$/, '{z}/{x}/{y}.pbf')], minzoom: 16, maxzoom: 16 };
}

const grow = (size: number): ExpressionSpecification => ['interpolate', ['exponential', 2], ['zoom'], 17, size / 2, 20, size * 4];

type Palette = ReturnType<typeof mapPalette>;
const line = (id: string, layer: string, paint: Record<string, unknown>, more: object = {}) => ({
  id, type: 'line', source: streetTilesSource, 'source-layer': layer, minzoom: streetTilesZoom, paint, ...more,
}) as LayerSpecification;
const area = (id: string, layer: string, color: string) => ({
  id, type: 'fill', source: streetTilesSource, 'source-layer': layer, minzoom: streetTilesZoom, paint: { 'fill-color': color },
}) as LayerSpecification;

/** Footpaths, which lie under the streets and sidewalks they lead to. */
export function streetPathLayers(palette: Palette): LayerSpecification[] {
  const width = (size: (width: number) => number): ExpressionSpecification =>
    ['interpolate', ['exponential', 2], ['zoom'], ...footpathWidthBand.flatMap(([zoom, value]) => [zoom, size(value)])] as ExpressionSpecification;
  const steps: ExpressionSpecification = ['==', ['get', 'style'], 'steps'];
  const round = { layout: { 'line-join': 'round', 'line-cap': 'round' } };
  return [
    line('street_paths_edge', 'path', { 'line-color': palette.sidewalkEdge, 'line-width': width((value) => value + 1.2) }, round),
    line('street_paths', 'path', { 'line-color': palette.footpathBand, 'line-width': width((value) => value) }, round),
    line('street_paths_dots', 'path', { 'line-color': palette.sidewalkDot, 'line-width': width((value) => value / 6.5), 'line-dasharray': [0, 2.5] },
      { ...round, minzoom: 17.5, filter: ['!', steps] }),
    line('street_paths_treads', 'path', { 'line-color': palette.sidewalkDot, 'line-width': width((value) => value * 0.85), 'line-dasharray': [0.09, 0.21] },
      { minzoom: 17.5, filter: steps }),
  ];
}

/** The ground of the streets, over the basemap's own lines for them. */
export function streetGroundLayers(palette: Palette): LayerSpecification[] {
  return [
    // Asks for the tiles a little early, so they are there at the zoom that draws them.
    { id: 'street_ready', type: 'fill', source: streetTilesSource, 'source-layer': 'road', minzoom: 16, maxzoom: streetTilesZoom, paint: { 'fill-opacity': 0 } },
    area('street_road', 'road', palette.streetClose),
    line('street_sidewalk_edge', 'edge', { 'line-color': palette.sidewalkEdge, 'line-width': 1.6 }),
    area('street_sidewalk', 'sidewalk', palette.sidewalk),
    area('street_kerb', 'kerb', palette.kerbApron),
    area('street_kerb_slope', 'slope', palette.kerbSlope),
    line('street_joint', 'joint', { 'line-color': palette.sidewalkJoint, 'line-width': grow(1) }, { minzoom: 17.5 }),
  ];
}
