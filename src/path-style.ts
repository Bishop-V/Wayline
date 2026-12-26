import type { ExpressionSpecification, LayerSpecification, LineLayerSpecification } from 'maplibre-gl';
import { sidewalkWidth } from './map-detail';
import type { mapPalette } from './map-palette';

type Palette = ReturnType<typeof mapPalette>;
type Surface = keyof Palette['surfaces'];

/** Joints, planks and dots show from here; further out they would blur into grey. */
const textureZoom = 17.5;
/** A joint's thickness as a share of the path's width. */
const joint = 0.04;

const scaled = (size: (width: number) => number) => ['interpolate', ['exponential', 2], ['zoom'],
  ...sidewalkWidth.flatMap(([zoom, width]) => [zoom, size(width)])] as ExpressionSpecification;
const round = (line: LineLayerSpecification): LineLayerSpecification => ({ ...line, layout: { 'line-join': 'round', 'line-cap': 'round' } });

/** A pale band with a thin edge, which every sidewalk and footpath has. */
function band(line: LineLayerSpecification, palette: Palette, name: string): LineLayerSpecification[] {
  return [
    { ...round(line), id: name + '_edge', paint: { 'line-color': palette.sidewalkEdge, 'line-width': scaled((width) => width + 1.5) } },
    { ...round(line), paint: { 'line-color': palette.sidewalk, 'line-width': scaled((width) => width) } },
  ];
}

type Color = string | ExpressionSpecification;
const texture = (line: LineLayerSpecification, id: string): LineLayerSpecification =>
  ({ ...line, id, minzoom: Math.max(line.minzoom ?? 0, textureZoom) });

/**
 * Joints across a path, `every` so many widths. They are very short dashes of a line as wide as the path, so every map
 * app can draw them without an image, and they turn with the path.
 */
function jointsAcross(line: LineLayerSpecification, id: string, color: Color, every: number): LineLayerSpecification {
  return { ...texture(line, id), layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: { 'line-color': color, 'line-width': scaled((width) => width), 'line-dasharray': [joint, every - joint] } };
}

/** Rows of dots along a path: dashes of no length with round ends. */
function dots(line: LineLayerSpecification, name: string, color: Color): LineLayerSpecification[] {
  return [-1, 0, 1].map((row): LineLayerSpecification => ({ ...texture(round(line), `${name}_dots_${row + 2}`), paint: {
    'line-color': color, 'line-width': scaled((width) => width / 8), 'line-dasharray': [0, 2.6],
    'line-offset': scaled((width) => row * width / 3.1),
  } }));
}

/** A sidewalk is one square slab after another, each as wide as the sidewalk. */
export function sidewalkLayers(line: LineLayerSpecification, palette: Palette, name = 'sidewalk'): LayerSpecification[] {
  return [...band(line, palette, name), jointsAcross(line, name + '_joints', palette.sidewalkJoint, 1)];
}

/**
 * A footpath is a dotted band. The pieces that carry some on to the sidewalk, `links`, join it with no edge between:
 * their edges lie under every band, and each covers the last dots of its path with its own.
 */
export function footpathLayers(line: LineLayerSpecification, palette: Palette, links?: LineLayerSpecification): LayerSpecification[] {
  const [edge, path] = band({ ...line, id: 'footpath' }, palette, 'footpath');
  const drawn = [path, ...dots(line, 'footpath', palette.sidewalkDot)];
  if (!links) return [edge, ...drawn];
  const [linkEdge, link] = band(links, palette, links.id);
  // Square at its start, so it covers no dots but the ones it draws again.
  link.layout = { ...link.layout, 'line-cap': 'butt' };
  return [edge, linkEdge, ...drawn, link, ...dots(links, links.id, palette.sidewalkDot)];
}

/**
 * Paths whose lines say what they are made of, in `surface`, drawn over their plain band: slabs of concrete, small
 * paving stones or bricks, wooden planks, grains of gravel or earth, and flat asphalt, sand and grass.
 */
export function surfaceLayers(line: LineLayerSpecification, palette: Palette): LayerSpecification[] {
  const name = line.id;
  const surfaces = Object.keys(palette.surfaces) as Surface[];
  const color = (shade: 0 | 1) => ['match', ['get', 'surface'],
    ...surfaces.flatMap((surface) => [surface, palette.surfaces[surface][shade]]), palette.sidewalk] as unknown as ExpressionSpecification;
  const made = (...of: Surface[]): LineLayerSpecification =>
    ({ ...line, filter: ['all', line.filter as ExpressionSpecification, ['in', ['get', 'surface'], ['literal', of]]] });
  const pavers = made('stone', 'brick');
  return [
    { ...round(made(...surfaces)), paint: { 'line-color': color(0), 'line-width': scaled((width) => width) } },
    jointsAcross(made('concrete'), name + '_slabs', color(1), 1),
    jointsAcross(made('wood'), name + '_planks', color(1), 0.2),
    jointsAcross(pavers, name + '_pavers', color(1), 1 / 3),
    ...[-1, 1].map((side, i): LineLayerSpecification => ({ ...texture(round(pavers), `${name}_pavers_${i + 1}`), paint: {
      'line-color': color(1), 'line-width': scaled((width) => width * joint), 'line-offset': scaled((width) => side * width / 6),
    } })),
    ...dots(made('gravel', 'earth'), name, color(1)),
  ];
}
