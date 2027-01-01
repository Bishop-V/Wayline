// Lane lines, lane arrows and crosswalks for the closest zooms, built from OpenStreetMap lane and crossing tags by
// scripts/prepare-street-markings.mjs, in small grid cells and as one regional file.
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification, SymbolLayerSpecification } from 'maplibre-gl';
import type { Theme } from './map-palette';
import { asset } from './region';
import { onStreetBikeLaneWidth, roadWidth, widthAt, widthGrowth } from './map-detail';
import { cellLoader } from './map-cells';
import { streetTilesSource, streetTilesZoom } from './street-tiles';

export const streetMarkingsSource = 'street-markings';
export const streetMarkingsFile = 'street-markings.geojson';

// MapLibre zoom levels. Google shows lane lines, turn arrows and crosswalks one step later on its scale, from about its
// zoom 18 when a junction fills the screen, so they come in here over the half step before 17.5 and 18.
export const streetMarkingZoom = { crossing: 17, lanes: 17.5, arrows: 18 };
/** Where crossings with no paint show, faintly. */
const unmarkedCrossingZoom = 18;
/** The web map fetches markings once the view nears the first zoom that shows them. */
export const streetMarkingsFetchZoom = streetMarkingZoom.crossing - 0.5;
/** The most lanes a road can have and still get a line between each, as scripts/prepare-street-markings.mjs keeps. */
export const maxMarkedLanes = 8;

function streetMarkingColors(theme: Theme) {
  // A shade off each road's own fill, so the markings read without competing with names and routes.
  return theme === 'dark'
    ? {
      zebra: '#8b97a8', surface: '#525d6e', lane: '#667183', localLane: '#5b6677', highwayLane: '#7488a6', arrow: '#8792a2', highwayArrow: '#7c8fac',
      bikeLaneEdge: '#66738a', bikeLaneCrossing: '#2f6b4c', bikeRed: '#6e4541', bikeBlue: '#3b5379',
    }
    : {
      zebra: '#e4ebf2', surface: '#bfccd9', lane: '#cfd9e4', localLane: '#c6d1dd', highwayLane: '#c4d0e0', arrow: '#6f8096', highwayArrow: '#c4d0e0',
      bikeLaneEdge: '#eaeff5', bikeLaneCrossing: '#93d5b2', bikeRed: '#dba49b', bikeBlue: '#9cb8e2',
    };
}

/** Markings around a view. Each one is in every grid cell it touches, so the loader needs no margin. */
export const streetMarkingsAround = cellLoader<{ marking: string; lanes?: number; road?: string; style?: string; side?: string }>({
  directory: 'street-markings', regionalFile: streetMarkingsFile, maxCells: 16, firstPointCells: false,
});

/** `data` is a URL for the native apps; the web map starts empty and loads the cells as the view nears street level. */
export function streetMarkingsSourceSpec(data: GeoJSONSourceSpecification['data'] = asset(streetMarkingsFile)): GeoJSONSourceSpecification {
  return { type: 'geojson', data, buffer: 16, tolerance: 0.2 };
}

const marking = (value: string): ExpressionSpecification => ['==', ['get', 'marking'], value];
const byRoad = (highway: string | number, local: string | number, major: string | number) =>
  ['match', ['get', 'road'], 'highway', highway, 'local', local, major] as ExpressionSpecification;
// The road widths that the lines are spread across, at the zooms where the road width curves have their stops.
const laneStops = [17, 18, 20];

/**
 * On-street bike lanes (`cycleway=*` / `cycleway:left=*` / `cycleway:right=*` / `cycleway:both=*`), painted on the road
 * as they are on the street: the road's own asphalt, set off from traffic by a solid line, from zoom 17.
 */
function bikeLaneMarkingLayers(theme: Theme): LayerSpecification[] {
  const colors = streetMarkingColors(theme);
  const sideSign: ExpressionSpecification = ['match', ['get', 'side'], 'left', -1, 1];
  // In from the middle of the road, as a number of lane widths in from the road's edge.
  const offset = (lanes: number): ExpressionSpecification => ['interpolate', widthGrowth, ['zoom'], ...laneStops.flatMap((zoom) => {
    const lane = widthAt(onStreetBikeLaneWidth, zoom) * lanes;
    return [zoom, ['*', sideSign, byRoad(
      widthAt(roadWidth.highway, zoom) / 2 - lane,
      widthAt(roadWidth.local, zoom) / 2 - lane,
      widthAt(roadWidth.major, zoom) / 2 - lane,
    )]];
  })] as ExpressionSpecification;
  const layer = (id: string, has: string | undefined, paint: Record<string, unknown>): LayerSpecification => ({
    id,
    type: 'line',
    source: streetMarkingsSource,
    minzoom: streetTilesZoom,
    filter: has ? ['all', marking('bike_lane'), ['has', has]] : marking('bike_lane'),
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint,
  }) as LayerSpecification;
  const line = { 'line-color': colors.bikeLaneEdge, 'line-width': ['interpolate', widthGrowth, ['zoom'], 17, 0.9, 18, 1.5, 20, 5] };
  return [
    // Only a lane that the map says is painted all along has a colour of its own.
    layer('street_bike_lanes_colour', 'colour', {
      'line-color': ['match', ['get', 'colour'], 'red', colors.bikeRed, 'blue', colors.bikeBlue, colors.bikeLaneCrossing],
      'line-width': ['interpolate', widthGrowth, ['zoom'], ...onStreetBikeLaneWidth.flat()],
      'line-offset': offset(0.5),
    }),
    layer('street_bike_lanes', undefined, { ...line, 'line-offset': offset(1) }),
    // The second line of a painted buffer, out in the traffic's side of the lane's own.
    layer('street_bike_lanes_buffer', 'buffered', { ...line, 'line-offset': offset(1.35) }),
  ];
}

/**
 * One layer for each line between lanes: the kth line sits k lane widths in from the road's left edge, as a share of
 * the road's drawn width, so it follows the road at every zoom.
 */
function laneLines(theme: Theme): LayerSpecification[] {
  const colors = streetMarkingColors(theme);
  return Array.from({ length: maxMarkedLanes - 1 }, (_, i): LayerSpecification => {
    const line = i + 1;
    const share: ExpressionSpecification = ['+', -1, ['/', 2 * line, ['get', 'lanes']]];
    return {
      id: 'street_lanes_' + line, type: 'line', source: streetMarkingsSource, minzoom: streetMarkingZoom.lanes,
      filter: ['all', marking('lanes'), ['>', ['get', 'lanes'], line]],
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': byRoad(colors.highwayLane, colors.localLane, colors.lane),
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], streetMarkingZoom.lanes, 0.6, 18, 0.8, 20, 2],
        'line-dasharray': [4, 4],
        'line-offset': ['interpolate', widthGrowth, ['zoom'], ...laneStops.flatMap((zoom) => [zoom, ['*', share,
          byRoad(widthAt(roadWidth.highway, zoom) / 2, widthAt(roadWidth.local, zoom) / 2, widthAt(roadWidth.major, zoom) / 2)]])],
        'line-opacity': 1,
      },
    } as LayerSpecification;
  });
}

/**
 * Markings draw on the road surface, above every road at ground level and below bridges and names: lane lines, then
 * turn arrows, then crosswalks mapped only as a point on the road. `crossing` is the paint of the footpaths that the
 * crosswalks continue. `fromTiles` takes the crosswalks from the street tiles, where they end at the curb.
 */
export function streetMarkingLayers(
  theme: Theme,
  crossing: { color: string; width: ExpressionSpecification },
  fromTiles: boolean,
): LayerSpecification[] {
  const colors = streetMarkingColors(theme);
  return [
    ...bikeLaneMarkingLayers(theme),
    ...laneLines(theme),
    {
      id: 'street_arrows', type: 'fill', source: streetMarkingsSource, minzoom: streetMarkingZoom.arrows, filter: marking('arrow'),
      paint: {
        'fill-color': ['match', ['get', 'road'], 'highway', colors.highwayArrow, colors.arrow],
        'fill-opacity': 1,
      },
    },
    ...crossingLayers(theme, crossing, fromTiles),
  ];
}

/**
 * Keeps street names off painted crosswalks and one-way arrows out of junctions: an unseen letter about as wide as a
 * side street at each, which takes its space in the label placement before the labels that must avoid it.
 */
export function arrowClearLayers(closeTiles = false): LayerSpecification[] {
  const layer = (id: string, marked: string, placement: 'point' | 'line-center') => ({
    id, type: 'symbol', source: streetMarkingsSource, minzoom: streetMarkingsFetchZoom, filter: marking(marked),
    layout: {
      'symbol-placement': placement, 'text-field': 'O', 'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['exponential', 2], ['zoom'],
        ...[17, 18, 20].flatMap((zoom) => [zoom, widthAt(roadWidth.local, zoom)])],
      'text-rotation-alignment': 'viewport', 'text-pitch-alignment': 'viewport',
      'text-padding': 0,
    },
    paint: { 'text-opacity': 0 },
  }) as SymbolLayerSpecification;
  const crossings = layer('arrows_clear_crossings', 'crossing', 'line-center');
  const clearCrossings: SymbolLayerSpecification = {
    ...crossings,
    minzoom: streetMarkingZoom.crossing,
    ...(closeTiles ? { source: streetTilesSource, 'source-layer': 'crossing', filter: ['!=', ['get', 'style'], 'none'] } : {}),
    layout: { ...crossings.layout, 'text-allow-overlap': true },
  };
  const marked: LayerSpecification[] = [layer('arrows_clear_junctions', 'junction', 'point'), clearCrossings];
  if (!closeTiles) return marked;
  // Over a building or a bridge that the arrow's road runs under. These are close together, so each is kept.
  const under = layer('arrows_clear_under', 'junction', 'point');
  delete under.filter;
  const tiles = { source: streetTilesSource, 'source-layer': 'arrow_clear', minzoom: streetTilesZoom };
  const held = { ...under, ...tiles, layout: { ...under.layout, 'text-allow-overlap': true } };
  // And where a bridge hides the ground: names of what is under it go elsewhere along their way, or nowhere.
  return [...marked, held, { ...held, id: 'names_clear_under', 'source-layer': 'name_clear' }];
}

/** How far a crosswalk reaches along the road, doubling in pixels with each zoom as the ground does. */
const crossingDepth: [number, number][] = [[17, 5.5], [18, 10], [20, 38]];

/**
 * Crosswalks as they are painted. Each feature is a line from curb to curb, so dashes along it are bars that run the
 * way the traffic does. Nothing is painted on an unmarked crossing: two faint broken lines only say where it is.
 */
function crossingLayers(theme: Theme, plain: { color: string; width: ExpressionSpecification }, fromTiles: boolean): LayerSpecification[] {
  const colors = streetMarkingColors(theme);
  const depth = (size: (width: number) => number): ExpressionSpecification => ['interpolate', ['exponential', 2], ['zoom'],
    ...crossingDepth.flatMap(([zoom, width]) => [zoom, size(width)])] as ExpressionSpecification;
  // No offset for one style, whose lines lie where they are painted.
  const offsetUnless = (style: string, size: (width: number) => number): ExpressionSpecification =>
    ['interpolate', ['exponential', 2], ['zoom'], ...crossingDepth.flatMap(([zoom, width]) =>
      [zoom, ['case', ['==', ['get', 'style'], style], 0, size(width)]])] as ExpressionSpecification;
  const source = fromTiles ? { source: streetTilesSource, 'source-layer': 'crossing' } : { source: streetMarkingsSource };
  const crossings = (style: ExpressionSpecification) => ['all', ...(fromTiles ? [] : [marking('crossing')]), style] as ExpressionSpecification;
  const styles = (...names: string[]) => crossings(['in', ['get', 'style'], ['literal', names]]);
  const layer = (id: string, filter: ExpressionSpecification, paint: Record<string, unknown>, cap: 'butt' | 'round' = 'butt') => ({
    id, type: 'line', ...source, minzoom: streetMarkingZoom.crossing, filter, layout: { 'line-cap': cap },
    paint: { 'line-color': colors.zebra, 'line-opacity': 0.95, ...paint },
  }) as LayerSpecification;
  // The two lines along the edges of a crosswalk, solid or broken.
  const edges = (name: string, names: string[], dasharray?: number[], cap?: 'round') => [-0.5, 0.5].map((side, i) =>
    layer(`street_crossings_${name}_${i + 1}`, styles(...names), {
      'line-width': depth((width) => width / 8), 'line-offset': depth((width) => side * width),
      ...(dasharray ? { 'line-dasharray': dasharray } : {}),
    }, cap));
  return [
    layer('street_crossings_surface', styles('surface'), { 'line-color': colors.surface, 'line-width': depth((width) => width) }),
    layer('street_crossings', styles('zebra', 'ladder', 'marked'),
      { 'line-width': depth((width) => width), 'line-dasharray': [0.12, 0.14] }),
    ...edges('lines', ['lines', 'ladder']),
    ...edges('dashes', ['dashes'], [3, 3]),
    ...edges('dots', ['dots'], [0, 2.2], 'round'),
    // A crossing with nothing said about its paint, as in cells built before styles, keeps a plain line, and
    // the triangles of a junction walked across both ways are drawn in white.
    layer('street_crossings_plain', crossings(['match', ['get', 'style'],
      ['zebra', 'ladder', 'marked', 'lines', 'dashes', 'dots', 'surface', 'cycle', 'turn', 'edge', 'none'], false, true]),
      { 'line-color': ['match', ['get', 'style'], 'box', colors.zebra, plain.color], 'line-width': plain.width }),
    // Much fainter than any paint, and only closer in, so the two can't be taken for each other.
    ...[-0.5, 0.5].map((side, i) => ({
      ...layer(`street_crossings_unmarked_${i + 1}`,
        fromTiles ? styles('none') : marking('crossing_unmarked'), {
          'line-width': depth((width) => width / 14), 'line-offset': depth((width) => side * width),
          'line-dasharray': [2.5, 3.5], 'line-opacity': 0.4,
        }),
      minzoom: unmarkedCrossingZoom,
    })),
    // Last, so no crosswalk's line is painted across a bike crossing's green.
    layer('street_crossings_cycle', styles('cycle', 'turn'),
      { 'line-color': colors.bikeLaneCrossing, 'line-width': depth((width) => width * 0.85), 'line-opacity': 1 }),
    // A band that turns comes with its edges as lines of their own, drawn where they lie.
    ...[-0.5, 0.5].map((side, i) => layer(`street_crossings_cycle_edge_${i + 1}`, styles('cycle', 'edge'), {
      'line-color': colors.zebra,
      'line-width': depth((width) => width / 6),
      'line-offset': offsetUnless('edge', (width) => side * width * 0.85),
      // Square blocks, as the paint is.
      'line-dasharray': [1, 1],
      'line-opacity': 0.95,
    })),
  ];
}
