import { addProtocol } from 'maplibre-gl';
import type { ExpressionSpecification, LayerSpecification, LineLayerSpecification, VectorSourceSpecification } from 'maplibre-gl';
import { bikeLaneArrowImage, bikeLaneImage, garageSignImage } from './ground-areas';
import { bridgeEdgeWidth, footpathWidthBand } from './map-detail';
import type { mapPalette } from './map-palette';
import { surfaceLayers, surfaceColor } from './path-style';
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

const pathWidth = (size: (width: number) => number): ExpressionSpecification =>
  ['interpolate', ['exponential', 2], ['zoom'], ...footpathWidthBand.flatMap(([zoom, value]) => [zoom, size(value)])] as ExpressionSpecification;
/** A trail's share of a footpath's width. */
export const trailShare = 0.62;

/** Which lines of a layer are bike paths, trails, steps and sidewalks, by their `style`. */
interface PathKinds { cycle: string[]; trail: string[]; steps: string[]; sidewalk?: string[] }

/**
 * A bike path's colour: asphalt where it is a lane of a street, and otherwise a paler path by what it is made of.
 * Paint that the map says it has comes before both.
 */
function bikeBand(palette: Palette): ExpressionSpecification {
  const { green, red, blue } = palette.bikePaint;
  const made = Object.entries(palette.surfaces).filter(([name]) => name !== 'concrete' && name !== 'asphalt')
    .flatMap(([name, [fill]]) => [name, fill]);
  return ['case', ['has', 'colour'], ['match', ['get', 'colour'], 'green', green, 'red', red, 'blue', blue, palette.bikeLaneBand],
    ['has', 'lane'], palette.bikeLaneBand,
    ['match', ['get', 'surface'], 'asphalt', palette.bikePath.asphalt, ...made, palette.bikePath.concrete]] as unknown as ExpressionSpecification;
}

const bikeEdge = (palette: Palette): ExpressionSpecification => ['case', ['has', 'lane'], palette.bikeLaneEdge, palette.sidewalkEdge];

/**
 * Paths of every kind: the sidewalks' pale band with its thin edge, all edges first, so paths that meet or run side by
 * side are one surface. Only the mark inside tells them apart: dots on a footpath, treads on steps, and a line on a
 * bike path (`cycleLineLayer`). A trail is slimmer.
 */
export function pathLayers(
  id: string, layer: string, palette: Palette, of: ExpressionSpecification, { cycle, trail, steps, sidewalk = [] }: PathKinds,
  marksEnds = false,
): LayerSpecification[] {
  const is = (kinds: string[]): ExpressionSpecification => ['in', ['get', 'style'], ['literal', kinds]];
  const width = (size: (width: number) => number) =>
    pathWidth((value) => ['case', is(trail), size(value * trailShare), size(value)] as unknown as number);
  const all = (cap: 'butt' | 'round', filter = of) => ({ layout: { 'line-join': 'round', 'line-cap': cap }, filter });
  // Where the server marks where paths stop, only those ends are round and the rest meet square.
  const ends: ExpressionSpecification = ['all', of, ['has', 'end']];
  const rounded = (suffix: string, color: string, size: (value: number) => number) => (marksEnds
    ? [line(`${id}_${suffix}`, layer, { 'line-color': color, 'line-width': width(size) }, all('round', ends))] : []);
  // A footbridge is its path, with a thin railing along each side: its edge, a little wider and darker.
  const bridge = layer === 'walkway';
  const railed: ExpressionSpecification = ['has', 'rail'];
  const flat: ExpressionSpecification = ['has', 'flat'];
  return [
    // The shadow of a footbridge over a road, rails or water.
    ...(bridge ? [line(`${id}_shadow`, `${layer}_shade`, {
      'line-color': palette.bridgeShadow, 'line-width': width((value) => value + 11), 'line-blur': width((value) => value / 4 + 2),
    }, all('butt'))] : []),
    // An edge has no end, so none shows across a path that goes on in another line.
    line(`${id}_edge`, layer, {
      'line-color': bridge
        ? ['case', railed, palette.footbridgeRail, is(cycle), bikeEdge(palette), palette.sidewalkEdge]
        : ['case', is(cycle), bikeEdge(palette), palette.sidewalkEdge],
      'line-width': bridge ? pathWidth((value) => ['+', ['case', is(trail), value * trailShare, value], ['case', railed, 3, 1.2]] as unknown as number)
        : width((value) => value + 1.2),
    }, all('butt')),
    ...rounded('end_edges', palette.sidewalkEdge, (value) => value + 1.2),
    line(id, layer, { 'line-color': ['case', is(cycle), bikeBand(palette), palette.footpathBand], 'line-width': width((value) => value) }, all(marksEnds ? 'butt' : 'round', bridge ? ['all', of, ['!', flat]] : of)),
    // A footbridge's ends where the bridge does, with no round tip past its railings onto the path it leads to.
    ...(bridge ? [line(`${id}_flat`, layer, { 'line-color': ['case', is(cycle), bikeBand(palette), palette.footpathBand], 'line-width': width((value) => value) }, all('butt', ['all', of, flat]))] : []),
    ...rounded('ends', palette.footpathBand, (value) => value),
    line(`${id}_dots`, layer, { 'line-color': palette.sidewalkDot, 'line-width': width((value) => value / 6.5), 'line-dasharray': [0, 2.5] },
      { ...all('round', ['all', of, ['!', is([...cycle, ...steps, ...sidewalk])]]), minzoom: 17.5 }),
    // Each flight on its own, so none turns a corner.
    line(`${id}_treads`, `${layer}_treads`, { 'line-color': palette.sidewalkDot, 'line-width': pathWidth((value) => value * 0.85), 'line-dasharray': [0.09, 0.21] },
      { minzoom: 17.5, filter: ['all', of, is(steps)] }),
  ];
}

/**
 * What the paths' own shapes are made of, over their band and at its width, so no path is drawn twice. The server says
 * it on each line, cut where it changes.
 */
export function streetPathSurfaces(palette: Palette): LayerSpecification[] {
  const trail: ExpressionSpecification = ['==', ['get', 'style'], 'trail'];
  const width = (size: (width: number) => number) =>
    pathWidth((value) => ['case', trail, size(value * trailShare), size(value)] as unknown as number);
  const made = line('path_surface', 'path', {}, { filter: ['has', 'surface'] }) as LineLayerSpecification;
  const layout = (cap: 'butt' | 'round', filter: ExpressionSpecification) => ({ layout: { 'line-join': 'round', 'line-cap': cap }, filter });
  // Where a path with no surface of its own goes on past one that has it, a piece of it lies over what joins it there.
  const beside = (id: string, paint: Record<string, unknown>, extra: object) => line(id, 'path_over', paint, extra);
  return [
    ...surfaceLayers(made, palette, width, 'butt'),
    line('path_surface_ends', 'path', { 'line-color': surfaceColor(palette), 'line-width': width((value) => value) },
      layout('round', ['all', ['has', 'surface'], ['has', 'end']])),
    beside('path_over', { 'line-color': palette.footpathBand, 'line-width': width((value) => value) }, layout('butt', ['literal', true])),
    beside('path_over_dots', { 'line-color': palette.sidewalkDot, 'line-width': width((value) => value / 6.5), 'line-dasharray': [0, 2.5] },
      { ...layout('round', ['!=', ['get', 'style'], 'cycle']), minzoom: 17.5 }),
  ];
}

/** How the server names the kinds of the paths on bridges. */
export const bridgePathKinds: PathKinds = { cycle: ['cycleway'], trail: ['bridleway', 'path'], steps: ['steps'], sidewalk: ['sidewalk'] };

/** The line down the middle of bike paths, which also shows the way over a street. */
export function cycleLineLayer(id: string, palette: Palette, on: 'ground' | 'bridge' | 'low'): LayerSpecification {
  return line(id, 'cycle', {
    'line-color': palette.bikeLaneMark, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 1.1, 18, 1.6, 20, 4.4], 'line-dasharray': [4, 3], 'line-opacity': 0.8,
  }, { layout: { 'line-join': 'round', 'line-cap': 'butt' }, filter: on === 'ground' ? ['!', ['has', 'style']] : ['==', ['get', 'style'], on] });
}

/** The paths on low bridges, which the bridges above them cover. */
function lowPathLayers(palette: Palette): LayerSpecification[] {
  return [
    ...pathLayers('low_paths', 'walkway', palette, ['==', ['get', 'level'], 'low'], bridgePathKinds),
    cycleLineLayer('low_cycle_line', palette, 'low'),
    streetCycleSplitLayer('low_cycle_split', palette, 'split_low'),
  ];
}

/** Bike paths on the ground, drawn above streets and sidewalks so fixed road widths never hide them. */
export function streetCyclePathLayers(palette: Palette): LayerSpecification[] {
  const cycle: ExpressionSpecification = ['==', ['get', 'style'], 'cycle'];
  const layout = { 'line-join': 'round', 'line-cap': 'butt' } as const;
  return [
    line('street_cycle_paths_edge', 'path', { 'line-color': bikeEdge(palette), 'line-width': pathWidth((value) => value + 1.4) }, { layout, filter: cycle }),
    line('street_cycle_paths', 'path', { 'line-color': bikeBand(palette), 'line-width': pathWidth((value) => value) }, { layout, filter: cycle }),
    // The curb or painted buffer that keeps a path apart from the street it runs beside.
    line('street_cycle_curbs', 'cycle', {
      'line-color': palette.bikeCurb, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 1.2, 18, 2.4, 20, 9],
    }, { layout: { 'line-join': 'round', 'line-cap': 'round' }, filter: ['==', ['get', 'style'], 'curb'] }),
  ];
}

/** The painted line that splits a path into a side for walking and a side for bikes, over any line down its middle. */
export function streetCycleSplitLayer(id: string, palette: Palette, on: 'split' | 'split_bridge' | 'split_low'): LayerSpecification {
  return line(id, 'cycle', {
    'line-color': palette.bikeLaneMark, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 1.3, 18, 2, 20, 5.5],
  }, { filter: ['==', ['get', 'style'], on] });
}

/** The bike symbol painted along a path, with an arrow where it is ridden one way. */
export function streetCycleMarkLayer(): LayerSpecification {
  return {
    id: 'street_cycle_marks', type: 'symbol', source: streetTilesSource, 'source-layer': 'path', minzoom: 18,
    // Not on a split path: the map doesn't say which side is for bikes.
    filter: ['all', ['==', ['get', 'style'], 'cycle'], ['!', ['has', 'split']]],
    layout: {
      'symbol-placement': 'line', 'symbol-spacing': 160,
      'icon-image': ['case', ['has', 'oneway'], bikeLaneArrowImage, bikeLaneImage],
      // The top of the picture faces along the way ridden, as paint on the road does.
      'icon-rotate': 90, 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map',
      // Smaller where bikes go both ways, and to one side of the line down the middle.
      'icon-size': ['interpolate', ['exponential', 2], ['zoom'],
        18, ['case', ['has', 'oneway'], 0.45, 0.32], 20, ['case', ['has', 'oneway'], 1.8, 1.28]],
      'icon-offset': ['case', ['has', 'oneway'], ['literal', [0, 0]], ['literal', [6.5, 0]]],
      // Paint on the ground: it is placed after every name, so it never moves one.
      'icon-allow-overlap': true,
    },
  };
}

/** Paths, which lie under the streets and sidewalks they lead to. */
export function streetPathLayers(palette: Palette): LayerSpecification[] {
  return pathLayers('street_paths', 'path', palette, ['!=', ['get', 'style'], 'cycle'], { cycle: ['cycle'], trail: ['trail'], steps: ['steps'] }, true);
}

const joint = (id: string, color: string | ExpressionSpecification, filter: ExpressionSpecification) =>
  line(id, 'joint', { 'line-color': color, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 17.5, 0.75, 18.5, 1, 20, 1.8] },
    { minzoom: 17.5, filter });

/** The basemap's roads that the streets' tiles draw over again, on the ground and on bridges. */
const redrawn = /^roads_(?:bridges_)?(?:other|minor|minor_service|minor_access|link|major|highway)(?:_casing(?:_early|_late)?)?(?:_overview)?$/;
/** How wide such a line stays under them: its corners then stay inside their curves. */
const UNDER = 0.7;

/** A width that grows with the zoom, as it is up to just short of the streets' tiles and `UNDER` of that from there. */
function narrowed(width: unknown) {
  const [how, curve, input, ...rest] = width as [string, ['exponential', number], unknown, ...unknown[]];
  const stops = Array.from({ length: rest.length / 2 }, (_, i) => [rest[2 * i] as number, rest[2 * i + 1]] as const);
  const at = (zoom: number) => {
    const next = stops.findIndex(([z]) => z >= zoom);
    if (next <= 0) return stops[next < 0 ? stops.length - 1 : 0][1];
    const [[z0, from], [z1, to]] = [stops[next - 1], stops[next]];
    const t = (curve[1] ** (zoom - z0) - 1) / (curve[1] ** (z1 - z0) - 1);
    return ['+', ['*', from, 1 - t], ['*', to, t]];
  };
  const full = streetTilesZoom - 0.1;
  const under = (value: unknown) => ['*', value, UNDER];
  return [how, curve, input,
    ...stops.filter(([zoom]) => zoom < full).flat(), full, at(full), streetTilesZoom, under(at(streetTilesZoom)),
    ...stops.filter(([zoom]) => zoom > streetTilesZoom).flatMap(([zoom, value]) => [zoom, under(value)])] as ExpressionSpecification;
}

/** Narrows the basemap's road lines where the streets' tiles lie over them. They stay, for a view whose tiles haven't come.
 *  A style without `tiles` is left as it is. */
export function narrowUnderStreetTiles(layers: LayerSpecification[], tiles: boolean) {
  for (const layer of tiles ? layers : []) {
    if (layer.type !== 'line' || !redrawn.test(layer.id)) continue;
    const key = layer.paint!['line-gap-width'] !== undefined ? 'line-gap-width' : 'line-width';
    layer.paint = { ...layer.paint, [key]: narrowed(layer.paint![key]) };
  }
}

/** The ground of the streets, over the basemap's own lines for them. `lots` go over the road and under the sidewalks. */
export function streetGroundLayers(palette: Palette, lots: LayerSpecification[] = []): LayerSpecification[] {
  return [
    // Drawn by nobody: it only has the map ask for the tiles.
    { id: 'street_ready', type: 'fill', source: streetTilesSource, 'source-layer': 'road', minzoom: aheadZoom, maxzoom: streetTilesZoom, paint: { 'fill-opacity': 0 } },
    area('street_lane', 'lane', palette.streetClose),
    area('street_mouth', 'mouth', palette.earth),
    area('street_road', 'road', palette.streetClose),
    ...lots,
    area('street_bump', 'bump', palette.speedBump),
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

const railLine = (id: string, layer: string, palette: Palette, extra: Partial<LineLayerSpecification> = {}) => [
  // One line down the middle until there is room for both rails.
  line(id + '_middle', layer, { 'line-color': palette.railSteel, 'line-width': 1.2 }, { maxzoom: 18, filter: ['has', 'middle'], ...extra }),
  line(id, layer, { 'line-color': palette.railSteel, 'line-width': ['interpolate', ['linear'], ['zoom'], 18, 0.8, 20, 1.6] },
    { minzoom: 18, filter: ['!', ['has', 'middle']], ...extra }),
];

/** The gravel under railway tracks and the slopes of their embankments and cuttings: under the streets, so a road
 *  crosses over the bed. */
export function streetRailBedLayers(palette: Palette): LayerSpecification[] {
  return [
    area('street_rail_bank', 'rail_bank', palette.railBank),
    area('street_rail_shade', 'rail_shade', palette.railShade),
    area('street_rail_yard', 'rail_yard', palette.railBank),
    area('street_rail_bed', 'rail_bed', palette.railBed),
  ];
}

/** The rails on the ground, over the streets they cross, and the dashes of a tunnel. */
export function streetRailLayers(palette: Palette): LayerSpecification[] {
  return [
    // Where the tracks' tags aren't prepared: the basemap's line again over a road it crosses, which covers it there.
    line('street_rail_plain', 'rail_plain', { 'line-color': palette.railway, 'line-width': 1 }),
    ...railLine('street_rails', 'rail_line', palette),
    line('street_rail_tunnel', 'rail_tunnel', { 'line-color': palette.railSteel, 'line-width': 1.2, 'line-opacity': 0.6, 'line-dasharray': [3, 4] }),
  ];
}

/** Railway bridges, over the paths that pass under them. */
export function streetRailBridgeLayers(palette: Palette): LayerSpecification[] {
  return [
    // The deck's sides, outside it. Its ends are where the bed goes on, so no line goes across them, and the deck of
    // the track beside covers the side between two.
    line('street_rail_bridge_edge', 'rail_bridge_line', { 'line-color': palette.sidewalkEdge, 'line-width': 1.2,
      'line-gap-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 9, 20, 72] }, { filter: ['has', 'middle'], layout: { 'line-cap': 'butt' } }),
    area('street_rail_bridge', 'rail_bridge', palette.railBed),
    line('street_rail_bridge_side', 'rail_bridge_side', { 'line-color': palette.sidewalkEdge, 'line-width': 1.2 }),
    ...railLine('street_rail_bridge_rails', 'rail_bridge_line', palette),
  ];
}

/** A way through a building, faint over it: the ground under it is drawn with the streets. */
export function streetPassageLayers(palette: Palette, closeTiles: boolean): LayerSpecification[] {
  if (!closeTiles) return [];
  const through = area('street_passage', 'passage', palette.streetClose);
  return [
    { ...through, paint: { 'fill-color': palette.streetClose, 'fill-opacity': 0.45 } } as LayerSpecification,
    // The driveway under a parking garage's entrance, in the road's colour at the wall and soon gone.
    {
      ...area('street_garage_fade', 'garage_fade', palette.streetClose),
      paint: {
        'fill-color': palette.streetClose, 'fill-antialias': false,
        'fill-opacity': ['interpolate', ['linear'], ['to-number', ['get', 'step']], 0, 0.96, 8, 0.06],
      },
    } as LayerSpecification,
    // The sign at the entrance. It is below every name in the style, so names are placed first and it gives way to them.
    {
      id: 'street_garage_signs', type: 'symbol', source: streetTilesSource, 'source-layer': 'garage', minzoom: 17.5,
      layout: { 'icon-image': garageSignImage, 'symbol-placement': 'point', 'icon-rotation-alignment': 'viewport' },
    },
  ];
}

/** The colour of what a sidewalk is made of (0), or of the lines on it (1). */
function surface(palette: Palette, shade: 0 | 1, usual: string) {
  const made = Object.entries(palette.surfaces).map(([name, shades]) => [name, shades[shade]]);
  return ['match', ['get', 'style'], ...made.flat(), usual] as unknown as ExpressionSpecification;
}

/** A bridge's edge width, or `rail` on a footbridge. A zoom curve has to stay outermost, so the choice goes in it. */
const footbridgeOr = (width: unknown, rail: number): ExpressionSpecification => (width as unknown[]).map((part, i) =>
  (i > 2 && i % 2 === 0 ? ['case', ['has', 'narrow'], rail, part] : part)) as unknown as ExpressionSpecification;

/**
 * Bridges, the lowest first, so one that passes over another covers it. Each has a soft shadow, a deck in the streets'
 * own colour and a dark edge along its sides that fades out where the bridge comes down to the ground.
 */
export function streetBridgeLayers(palette: Palette, shadow: LineLayerSpecification['paint']): LayerSpecification[] {
  // A line along a side is half under the deck, so the shadow is drawn twice as wide as it shows.
  // A footbridge's is thinner: it has no lanes to stand off the ground.
  const sized = (property: unknown, street: number, narrow: number) => (property as unknown[]).map((part, i) =>
    (i > 2 && i % 2 === 0 ? ['case', ['has', 'narrow'], (part as number) * narrow, (part as number) * street] : part));
  const wide = sized(shadow!['line-width'], 2, 1.6);
  const soft = sized(shadow!['line-blur'], 1, 0.6);
  // The server fades it in sixteen steps, none of which shows. It starts and ends gently.
  const faded = ['interpolate', ['cubic-bezier', 0.4, 0, 0.6, 1], ['to-number', ['get', 'faded']], 0, 1, 17, 0];
  return ['low', '0', '1', '2', '3', '4'].flatMap((level) => {
    const only = { filter: ['==', ['get', 'level'], level], layout: { 'line-join': 'round', 'line-cap': 'butt' } };
    return [
      line(`street_bridge_shadow_${level}`, 'deck_shade', { ...shadow, 'line-width': wide, 'line-blur': soft, 'line-opacity': faded }, { ...only, layout: { ...only.layout, 'line-join': 'miter' } }),
      // A whole bridge, where its outline is mapped, lies under all the streets on it. A low one has only paths, and goes under those.
      // A footbridge's own outline has the colour of its path.
      ...(level === 'low' || level === '0' ? [{ ...area(`street_span_${level}`, 'span',
        ['case', ['has', 'narrow'], palette.footpathBand, palette.pedestrian]), filter: only.filter } as LayerSpecification] : []),
      ...(level === 'low' ? lowPathLayers(palette) : [{ ...area(`street_bridge_${level}`, 'deck', palette.streetClose), filter: only.filter } as LayerSpecification]),
      line(`street_bridge_edge_${level}`, 'deck_edge', {
        'line-color': ['case', ['has', 'narrow'], palette.footbridgeRail, palette.streetCloseBridgeCasing],
        'line-width': footbridgeOr(bridgeEdgeWidth, 2.6), 'line-opacity': faded,
      }, only),
    ];
  });
}
