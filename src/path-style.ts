import type { ExpressionSpecification, LayerSpecification, LineLayerSpecification } from 'maplibre-gl';
import { footpathWidthBand, sidewalkWidth } from './map-detail';
import type { WidthStops } from './map-detail';
import type { mapPalette } from './map-palette';

type Palette = ReturnType<typeof mapPalette>;
type Surface = keyof Palette['surfaces'];

/** Joints, planks and dots fade in from here; further out they would blur into grey. */
const textureZoom = 17.5;
/** A joint's thickness as a share of the path's width. */
const joint = 0.025;
/** Smooth fade for hairline textures so they never pop in suddenly. */
const textureFade: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], textureZoom, 0, textureZoom + 0.75, 1];

const scaledStops = (stops: WidthStops, size: (width: number) => number) => ['interpolate', ['exponential', 2], ['zoom'],
  ...stops.flatMap(([zoom, width]) => [zoom, size(width)])] as ExpressionSpecification;
const scaled = (size: (width: number) => number) => scaledStops(sidewalkWidth, size);
const scaledFootpath = (size: (width: number) => number) => scaledStops(footpathWidthBand, size);
const round = (line: LineLayerSpecification): LineLayerSpecification => ({ ...line, layout: { 'line-join': 'round', 'line-cap': 'round' } });

/** A pale band with a thin edge. */
function band(
  line: LineLayerSpecification,
  edgeColor: string,
  fillColor: string,
  name: string,
  scale: (size: (width: number) => number) => ExpressionSpecification = scaled,
): [LineLayerSpecification, LineLayerSpecification] {
  return [
    { ...round(line), id: name + '_edge', paint: { 'line-color': edgeColor, 'line-width': scale((width) => width + 1.2) } },
    { ...round(line), paint: { 'line-color': fillColor, 'line-width': scale((width) => width) } },
  ];
}

type Color = string | ExpressionSpecification;
const texture = (line: LineLayerSpecification, id: string): LineLayerSpecification =>
  ({ ...line, id, minzoom: Math.max(line.minzoom ?? 0, textureZoom) });

/**
 * Joints across a path, `every` so many widths. They are very short dashes of a line as wide as the path, so every map
 * app can draw them without an image, and they turn with the path.
 */
function jointsAcross(
  line: LineLayerSpecification,
  id: string,
  color: Color,
  every: number,
  scale: (size: (width: number) => number) => ExpressionSpecification = scaled,
): LineLayerSpecification {
  return {
    ...texture(line, id),
    // Bevel joins avoid MapLibre WebGL painting semicircular round-join pie wedges when a dash hits a bend.
    layout: { 'line-join': 'bevel', 'line-cap': 'butt' },
    paint: {
      'line-color': color,
      'line-width': scale((width) => width),
      'line-dasharray': [joint, every - joint],
      'line-opacity': textureFade,
    },
  };
}

/** A single clean centre row of fine subtle dots along a path, so curves never distort or bunch. */
function centreDots(
  line: LineLayerSpecification,
  name: string,
  color: Color,
  scale: (size: (width: number) => number) => ExpressionSpecification = scaledFootpath,
): LineLayerSpecification {
  return {
    ...texture(round(line), `${name}_dots_1`),
    paint: {
      'line-color': color,
      'line-width': scale((width) => width / 6.5),
      'line-dasharray': [0, 2.5],
      'line-opacity': textureFade,
    },
  };
}

/** A sidewalk is one calm slab after another, with hairline joints fading in close up. */
export function sidewalkLayers(
  line: LineLayerSpecification,
  palette: Palette,
  name = 'sidewalk',
  options: { omitJoints?: boolean } = {},
): LayerSpecification[] {
  const bands = band(line, palette.sidewalkEdge, palette.sidewalk, name);
  return options.omitJoints ? bands : [...bands, jointsAcross(line, name + '_joints', palette.sidewalkJoint, 1.15)];
}

/** Crisp explicit 2-point perpendicular concrete slab joints for web curb sidewalks (zero WebGL dash artifacts). */
export function curbSlabJointsLayer(source: string, palette: Palette, minzoom: number): LineLayerSpecification {
  return {
    id: 'curb_sidewalks_joints',
    type: 'line',
    source,
    minzoom: Math.max(minzoom, textureZoom),
    filter: ['==', ['get', 'path'], 'sidewalk-joint'],
    layout: { 'line-cap': 'butt' },
    paint: {
      'line-color': palette.sidewalkJoint,
      'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], textureZoom, 0.75, 18.5, 1.0, 20, 1.8],
      'line-opacity': textureFade,
    },
  };
}

/** Lowered kerbs (dropped-curb driveway aprons and pedestrian crosswalk ramps) where roads meet sidewalks. */
export function loweredKerbLayers(source: string, palette: Palette, minzoom: number): LayerSpecification[] {
  const kerbFade: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], minzoom, 0, minzoom + 0.5, 1];
  return [
    {
      id: 'curb_kerb_aprons',
      type: 'fill',
      source,
      minzoom,
      filter: ['==', ['get', 'path'], 'kerb-apron'],
      paint: { 'fill-color': palette.kerbApron, 'fill-opacity': kerbFade },
    },
    {
      id: 'curb_kerb_lips',
      type: 'fill',
      source,
      minzoom,
      filter: ['==', ['get', 'path'], 'kerb-lip'],
      paint: { 'fill-color': palette.kerbLip, 'fill-opacity': kerbFade },
    },
    {
      id: 'curb_kerb_wings',
      type: 'line',
      source,
      minzoom: Math.max(minzoom, textureZoom - 0.3),
      filter: ['==', ['get', 'path'], 'kerb-wing'],
      layout: { 'line-cap': 'butt' },
      paint: {
        'line-color': palette.kerbWing,
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 17.2, 0.8, 18.5, 1.15, 20, 2.0],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 17.2, 0, 17.8, 0.95],
      },
    },
  ];
}

/** Transverse stair treads for `steps` ways, rendered cleanly inside the footpath band. */
export function stepTreadsLayer(line: LineLayerSpecification, palette: Palette, name: string): LineLayerSpecification {
  return {
    ...texture(line, `${name}_treads`),
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: {
      'line-color': palette.sidewalkDot,
      'line-width': scaledFootpath((width) => width * 0.85),
      'line-dasharray': [0.09, 0.21],
      'line-opacity': textureFade,
    },
  };
}

/**
 * A footpath is a slightly slimmer pale band with a single clean centre row of subtle dots.
 * Ways tagged as `steps` draw crisp transverse stair treads instead of dots.
 */
export function footpathLayers(
  line: LineLayerSpecification,
  palette: Palette,
  name = 'footpath',
  options: { flatFilter?: ExpressionSpecification; stepsFilter?: ExpressionSpecification } = {},
): LayerSpecification[] {
  const dotLine: LineLayerSpecification = options.flatFilter ? { ...line, filter: options.flatFilter } : line;
  if (!options.stepsFilter) {
    const [edge, path] = band({ ...line, id: name }, palette.sidewalkEdge, palette.footpathBand, name, scaledFootpath);
    return [edge, path, centreDots(dotLine, name, palette.sidewalkDot, scaledFootpath)];
  }
  const [edge, path] = band({ ...dotLine, id: name }, palette.sidewalkEdge, palette.footpathBand, name, scaledFootpath);
  const stepsLine: LineLayerSpecification = { ...line, filter: options.stepsFilter };
  const stepsBand: LineLayerSpecification[] = [
    {
      ...stepsLine,
      id: `${name}_steps_edge`,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: { 'line-color': palette.sidewalkEdge, 'line-width': scaledFootpath((width) => width + 1.2) },
    },
    {
      ...stepsLine,
      id: `${name}_steps`,
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: { 'line-color': palette.footpathBand, 'line-width': scaledFootpath((width) => width) },
    },
  ];
  return [edge, path, ...stepsBand, centreDots(dotLine, name, palette.sidewalkDot, scaledFootpath), stepTreadsLayer(stepsLine, palette, name)];
}

/**
 * Paths whose lines say what they are made of, in `surface`, drawn over their plain band: slabs of concrete, small
 * paving stones or bricks, wooden planks, grains of gravel or earth, and flat asphalt, sand and grass.
 */
export function surfaceLayers(
  line: LineLayerSpecification,
  palette: Palette,
  scaleKind: 'sidewalk' | 'footpath' = 'sidewalk',
  options: { omitConcreteJoints?: boolean } = {},
): LayerSpecification[] {
  const scale = scaleKind === 'footpath' ? scaledFootpath : scaled;
  const name = line.id;
  const surfaces = Object.keys(palette.surfaces) as Surface[];
  const color = (shade: 0 | 1) => ['match', ['get', 'surface'],
    ...surfaces.flatMap((surface) => [surface, palette.surfaces[surface][shade]]), palette.sidewalk] as unknown as ExpressionSpecification;
  const made = (...of: Surface[]): LineLayerSpecification =>
    ({ ...line, filter: ['all', line.filter as ExpressionSpecification, ['in', ['get', 'surface'], ['literal', of]]] });
  const pavers = made('stone', 'brick');
  return [
    { ...round(made(...surfaces)), paint: { 'line-color': color(0), 'line-width': scale((width) => width) } },
    ...(options.omitConcreteJoints ? [] : [jointsAcross(made('concrete'), name + '_slabs', color(1), 1.15, scale)]),
    jointsAcross(made('wood'), name + '_planks', color(1), 0.25, scale),
    jointsAcross(pavers, name + '_pavers', color(1), 0.5, scale),
    {
      ...texture(round(pavers), `${name}_pavers_1`),
      paint: {
        'line-color': color(1),
        'line-width': scale((width) => width * joint),
        'line-opacity': textureFade,
      },
    },
    centreDots(made('gravel', 'earth'), name, color(1), scale),
  ];
}
