import { addProtocol } from 'maplibre-gl';
import type { ExpressionSpecification, LayerSpecification, LineLayerSpecification, VectorSourceSpecification } from 'maplibre-gl';
import { bikeLaneWidth, bridgeEdgeWidth, footpathWidthBand } from './map-detail';
import type { mapPalette } from './map-palette';
import { asset, serverData } from './region';

/**
 * Streets, sidewalks, lowered kerbs and crosswalks as finished shapes, worked out from whole streets by the server
 * (server/crates/wayline-streets), or by this device when it can't be reached. The map only gives them colours: it moves, cuts and joins nothing. No two of the
 * areas overlap, so their order can't change how a street looks.
 */
export const streetTilesSource = 'streets';
/** Lines give way to shapes here, where the basemap's street widths become true to the ground. */
export const streetTilesZoom = 17;
/** Tiles are asked for a little sooner, so that streets are whole when their shapes start to show. */
const aheadZoom = 16.4;

let version: Promise<string> | undefined;

/** What the server calls its street tiles just now. Fails when it has none, or can't be reached. */
async function serverVersion(): Promise<string> {
  const response = await fetch(asset('streets/tiles.json'));
  if (!response.ok) throw new Error('This server has no street tiles.');
  return (await response.json() as { version: string }).version;
}

/** A tile from the server. */
async function serverStreets(x: number, y: number, signal: AbortSignal): Promise<ArrayBuffer> {
  // The version in a tile's address lets browsers keep it until the server would draw it otherwise.
  const response = await fetch(asset(`streets/16/${x}/${y}.pbf`) + '?v=' + await version, { signal });
  if (!response.ok) throw new Error('Could not load a street tile (' + response.status + ').');
  return response.arrayBuffer();
}

/** Answers the map's asks for street tiles: with the server's, or else with the same shapes worked out on this device. */
export function serveStreetTiles(): void {
  if (version) return;
  version = serverData ? serverVersion() : Promise.reject(new Error('This site has no street tiles.'));
  version.catch(() => {});
  addProtocol('streets', async ({ url }, { signal }) => {
    const [x, y] = url.replace('streets://', '').split('/').map(Number);
    try {
      return { data: await serverStreets(x, y, signal) };
    } catch {
      signal.throwIfAborted();
      const { deviceStreets } = await import('./device-streets');
      return { data: await deviceStreets(x, y, signal) };
    }
  });
}

export function streetTilesSpec(): VectorSourceSpecification {
  return { type: 'vector', tiles: ['streets://{x}/{y}'], minzoom: 16, maxzoom: 16 };
}

const grow = (size: number): ExpressionSpecification => ['interpolate', ['exponential', 2], ['zoom'], 17, size / 2, 20, size * 4];

type Palette = ReturnType<typeof mapPalette>;
const line = (id: string, layer: string, paint: Record<string, unknown>, more: object = {}) => ({
  id, type: 'line', source: streetTilesSource, 'source-layer': layer, minzoom: streetTilesZoom, paint, ...more,
}) as LayerSpecification;
const area = (id: string, layer: string, color: string | ExpressionSpecification) => ({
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

const joint = (id: string, color: string | ExpressionSpecification, filter: ExpressionSpecification) =>
  line(id, 'joint', { 'line-color': color, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 17.5, 0.75, 18.5, 1, 20, 1.8] },
    { minzoom: 17.5, filter });

/** The ground of the streets, over the basemap's own lines for them. */
export function streetGroundLayers(palette: Palette): LayerSpecification[] {
  return [
    // Drawn by nobody: it only has the map ask for the tiles.
    { id: 'street_ready', type: 'fill', source: streetTilesSource, 'source-layer': 'road', minzoom: aheadZoom, maxzoom: streetTilesZoom, paint: { 'fill-opacity': 0 } },
    area('street_road', 'road', palette.streetClose),
    line('street_sidewalk_edge', 'edge', { 'line-color': palette.sidewalkEdge, 'line-width': 1.6 }),
    area('street_sidewalk', 'sidewalk', surface(palette, 0, palette.sidewalk)),
    area('street_kerb', 'kerb', palette.kerbApron),
    area('street_kerb_slope', 'slope', palette.kerbApron),
    area('street_kerb_tactile', 'tactile', palette.kerbTactile),
    // Most joints have one colour. Colours by surface wait for a street that has them, as they cost the map a moment.
    joint('street_joint', palette.sidewalkJoint, ['!', ['has', 'style']]),
    joint('street_joint_wing', palette.kerbWing, ['==', ['get', 'style'], 'wing']),
    joint('street_joint_surface', surface(palette, 1, palette.sidewalkJoint), ['all', ['has', 'style'], ['!=', ['get', 'style'], 'wing']]),
  ];
}

/** The colour of what a sidewalk is made of (0), or of the lines on it (1). */
function surface(palette: Palette, shade: 0 | 1, usual: string) {
  const made = Object.entries(palette.surfaces).map(([name, shades]) => [name, shades[shade]]);
  return ['match', ['get', 'style'], ...made.flat(), usual] as unknown as ExpressionSpecification;
}

/** Paths that pass under a whole bridge, fainter than on the ground, and hidden by the streets on it. */
function pathsBeneath(palette: Palette): LayerSpecification[] {
  const width = (stops: readonly (readonly [number, number])[]) => ['interpolate', ['exponential', 2], ['zoom'], ...stops.flat()];
  const cycle: ExpressionSpecification = ['==', ['get', 'style'], 'cycle'];
  return [
    line('street_beneath_foot', 'beneath', { 'line-color': palette.footpathBand, 'line-width': width(footpathWidthBand), 'line-opacity': 0.5 }, { filter: ['!', cycle] }),
    line('street_beneath_cycle', 'beneath', { 'line-color': palette.bikeLane, 'line-width': width(bikeLaneWidth), 'line-dasharray': [2, 1.8], 'line-opacity': 0.4 }, { filter: cycle }),
  ];
}

/**
 * Bridges, the lowest first, so one that passes over another covers it. Each has a soft shadow, a deck in the streets'
 * own colour and a dark edge along its sides that fades out where the bridge comes down to the ground.
 */
export function streetBridgeLayers(palette: Palette, shadow: LineLayerSpecification['paint']): LayerSpecification[] {
  // A line along a side is half under the deck, so the shadow is drawn twice as wide as it shows.
  const wide = (shadow!['line-width'] as unknown[]).map((part, i) => (i > 2 && i % 2 === 0 ? (part as number) * 2 : part));
  // The server fades it in sixteen steps, none of which shows. It starts and ends gently.
  const faded = ['interpolate', ['cubic-bezier', 0.4, 0, 0.6, 1], ['to-number', ['get', 'faded']], 0, 1, 17, 0];
  return ['0', '1', '2', '3', '4'].flatMap((level) => {
    const only = { filter: ['==', ['get', 'level'], level], layout: { 'line-join': 'round', 'line-cap': 'butt' } };
    return [
      line(`street_bridge_shadow_${level}`, 'deck_edge', { ...shadow, 'line-width': wide, 'line-opacity': faded }, only),
      // A whole bridge, where its outline is mapped, lies under all the streets on it.
      ...(level === '0' ? [area('street_span', 'span', palette.pedestrian), ...pathsBeneath(palette)] : []),
      { ...area(`street_bridge_${level}`, 'deck', palette.streetClose), filter: only.filter } as LayerSpecification,
      line(`street_bridge_edge_${level}`, 'deck_edge', {
        'line-color': palette.streetCloseBridgeCasing, 'line-width': bridgeEdgeWidth, 'line-opacity': faded,
      }, only),
    ];
  });
}
