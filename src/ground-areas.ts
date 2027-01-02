// Parking lots with the spots mapped in them, and squares by what they are paved with, on the web map.
import type { ExpressionSpecification, LayerSpecification } from 'maplibre-gl';
import { mapDetailsSource, mapDetailZoom } from './map-details';
import { mapPalette } from './map-palette';
import type { Theme } from './map-palette';
import { streetMarkingsSource } from './street-markings';
import { streetTilesSource, streetTilesZoom } from './street-tiles';

/** The one symbol layer that lies on the ground, under the streets' names and every pin. */
export const spotSignLayer = 'parking_spot_signs';
export const accessibleSpotImage = 'wayline-accessible-spot';
export const garageSignImage = 'wayline-garage-entrance';
export const bikeLaneImage = 'wayline-bike-lane';
export const bikeLaneArrowImage = 'wayline-bike-lane-one-way';
const garageSignSize = 20;
const pavingImage = (surface: PavedSurface | '') => 'wayline-paving-' + surface;

/** The surfaces with a pattern of their own. The others are one flat colour. */
const pavedSurfaces = ['stone', 'brick', 'concrete', 'wood'] as const;
type PavedSurface = typeof pavedSurfaces[number];

/** A lot is a shade off the streets, also further out, where those are paler. The rest is painted on it. */
function lotColors(theme: Theme) {
  return theme === 'dark'
    ? { far: '#2a313a', farEdge: '#39424d', close: '#394351', closeEdge: '#4d596a', paint: '#768396', sign: '#4a6385', figure: '#a9b8cc' }
    : { far: '#dfe7ee', farEdge: '#d3dbe4', close: '#bbc8d5', closeEdge: '#d6dee7', paint: '#ffffff', sign: '#8ba6c9', figure: '#f3f7fb' };
}

const marking = (value: string): ExpressionSpecification => ['==', ['get', 'marking'], value];

const lot: ExpressionSpecification = ['==', ['get', 'detail'], 'parking'];

/** Lots before the streets have their shapes: one even surface each, over the lanes in it. */
export function farLotLayers(theme: Theme): LayerSpecification[] {
  const colors = lotColors(theme);
  const fade: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], mapDetailZoom.parking, 0, mapDetailZoom.parking + 0.5, 1];
  const far = { source: mapDetailsSource, minzoom: mapDetailZoom.parking, maxzoom: streetTilesZoom, filter: lot };
  return [
    { ...far, id: 'parking', type: 'fill', paint: { 'fill-color': colors.far, 'fill-opacity': fade } },
    { ...far, id: 'parking_edge', type: 'line', layout: { 'line-join': 'round' },
      paint: { 'line-color': colors.farEdge, 'line-width': 1, 'line-opacity': fade } },
  ];
}

/**
 * Lots close in, over the streets' own shapes, so that no lane cuts one into pieces. Where spots are mapped, each has the
 * white lines painted along it, and an accessible one its wheelchair sign.
 */
export function lotLayers(theme: Theme): LayerSpecification[] {
  const colors = lotColors(theme);
  return [
    { id: 'parking_close', type: 'fill', source: mapDetailsSource, minzoom: streetTilesZoom, filter: lot, paint: { 'fill-color': colors.close } },
    { id: 'parking_close_edge', type: 'line', source: mapDetailsSource, minzoom: streetTilesZoom, filter: lot,
      layout: { 'line-join': 'round' }, paint: { 'line-color': colors.closeEdge, 'line-width': 1.4 } },
    { id: 'parking_spots', type: 'fill', source: streetMarkingsSource, minzoom: streetTilesZoom, filter: marking('spot'),
      paint: { 'fill-color': colors.close } },
    { id: 'parking_spot_lines', type: 'line', source: streetMarkingsSource, minzoom: streetTilesZoom, filter: marking('spot_lines'),
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': colors.paint, 'line-width': ['interpolate', ['exponential', 1.7], ['zoom'], 17, 0.7, 18, 1.1, 20, 3.2] } },
    { id: spotSignLayer, type: 'symbol', source: streetMarkingsSource, minzoom: 17.5, filter: marking('spot_accessible'),
      layout: {
        'icon-image': accessibleSpotImage, 'icon-rotate': ['get', 'turn'], 'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
        // Painted on the ground, so it grows with it: about 1.7 m wide.
        'icon-size': ['interpolate', ['exponential', 2], ['zoom'], 17, 4.4 / signSize, 20, 35 / signSize],
      } },
  ];
}

/** Squares that say what they are paved with, over the paths that only lead across them. */
export function squareLayers(theme: Theme): LayerSpecification[] {
  const palette = mapPalette(theme);
  const on = { source: streetTilesSource, 'source-layer': 'square', minzoom: streetTilesZoom };
  const color = ['match', ['get', 'style'],
    ...Object.entries(palette.surfaces).flatMap(([surface, [fill]]) => [surface, fill]), palette.pedestrian] as unknown as ExpressionSpecification;
  return [
    { ...on, id: 'squares_edge', type: 'line', layout: { 'line-join': 'round' }, paint: { 'line-color': palette.sidewalkEdge, 'line-width': 1.6 } },
    { ...on, id: 'squares', type: 'fill', paint: { 'fill-color': color } },
    { ...on, id: 'squares_paving', type: 'fill', minzoom: 17.5, filter: ['in', ['get', 'style'], ['literal', [...pavedSurfaces]]],
      paint: { 'fill-pattern': ['concat', pavingImage(''), ['get', 'style']] } },
  ];
}

/** The side of the wheelchair sign's image, in CSS pixels. */
const signSize = 32;

/** Rows of blocks, `across` by `down`, each row starting half a block further on, as one tile that joins its neighbours. */
function drawBlocks(context: CanvasRenderingContext2D, color: string, across: number, down: number) {
  context.fillStyle = color;
  for (const row of [0, 1]) {
    context.fillRect(0, row * down, across, 0.7);
    context.fillRect(row * across / 2, row * down, 0.7, down);
  }
}

/** The joints of each paving: the tile's size, and what is drawn on it. */
const paving: Record<PavedSurface, { width: number; height: number; draw: (context: CanvasRenderingContext2D, color: string) => void }> = {
  stone: { width: 12, height: 12, draw: (context, color) => drawBlocks(context, color, 12, 6) },
  brick: { width: 9, height: 8, draw: (context, color) => drawBlocks(context, color, 9, 4) },
  concrete: { width: 16, height: 16, draw: (context, color) => {
    context.fillStyle = color;
    context.fillRect(0, 0, 16, 0.7);
    context.fillRect(0, 0, 0.7, 16);
  } },
  wood: { width: 6, height: 6, draw: (context, color) => {
    context.fillStyle = color;
    context.fillRect(0, 0, 6, 0.7);
  } },
};

/** The sign painted on an accessible spot: a wheelchair (from Lucide, ISC licence) on soft blue. */
function drawAccessibleSpot(context: CanvasRenderingContext2D, theme: Theme) {
  const colors = lotColors(theme);
  context.fillStyle = colors.sign;
  context.beginPath();
  context.roundRect(0, 0, signSize, signSize, 4);
  context.fill();
  context.translate(4, 4);
  context.strokeStyle = colors.figure;
  context.lineWidth = 2.4;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke(new Path2D('M17 4a1 1 0 1 1-2 0a1 1 0 1 1 2 0M18 19l1-7l-6 1M5 8l3-3l5.5 3l-2.36 3.5M4.24 14.5a5 5 0 0 0 6.88 6M13.76 17.5a5 5 0 0 0-6.88-6'));
}

/** A small round parking sign, its letter drawn as strokes so no font is needed. */
function drawGarageSign(context: CanvasRenderingContext2D, theme: Theme) {
  const [face, ink] = theme === 'dark' ? ['#2b3442', '#c6d1dd'] : ['#ffffff', '#56677d'];
  const middle = garageSignSize / 2;
  context.fillStyle = face;
  context.strokeStyle = ink;
  context.lineWidth = 1.5;
  context.beginPath();
  context.arc(middle, middle, middle - 1, 0, Math.PI * 2);
  context.fill();
  context.stroke();
  context.lineWidth = 2;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  context.moveTo(8, 14.5);
  context.lineTo(8, 5.5);
  context.lineTo(10.5, 5.5);
  context.arc(10.5, 8.25, 2.75, -Math.PI / 2, Math.PI / 2);
  context.lineTo(8, 11);
  context.stroke();
}

/** The images those layers use, drawn at the map's pixel density. */
/** The bicycle painted on a lane, seen from above, with an arrow ahead of it where the lane goes one way. */
function drawBikeLaneMark(context: CanvasRenderingContext2D, color: string, arrow: boolean) {
  context.strokeStyle = color;
  context.lineWidth = 2;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  // Two wheels, then the frame, the saddle and the handlebars.
  for (const x of [4.5, 13.5]) {
    context.moveTo(x + 3.5, 23);
    context.arc(x, 23, 3.5, 0, Math.PI * 2);
  }
  context.moveTo(4.5, 23);
  for (const [x, y] of [[7.5, 18], [12, 18], [9, 23], [7.5, 18], [7, 16.5]]) context.lineTo(x!, y!);
  context.moveTo(13.5, 23);
  for (const [x, y] of [[11.5, 16], [13.5, 16]]) context.lineTo(x!, y!);
  context.moveTo(5.8, 16.5);
  context.lineTo(8.6, 16.5);
  if (arrow) {
    context.moveTo(9, 11);
    context.lineTo(9, 2);
    context.moveTo(5.5, 5.5);
    context.lineTo(9, 2);
    context.lineTo(12.5, 5.5);
  }
  context.stroke();
}

export function groundAreaImages(theme: Theme, pixelRatio: number) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas 2D is unavailable.');
  const image = (id: string, width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) => {
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.scale(canvas.width / width, canvas.height / height);
    draw(context);
    return { id, image: context.getImageData(0, 0, canvas.width, canvas.height) };
  };
  const { surfaces } = mapPalette(theme);
  return [
    image(accessibleSpotImage, signSize, signSize, (context) => drawAccessibleSpot(context, theme)),
    image(garageSignImage, garageSignSize, garageSignSize, (context) => drawGarageSign(context, theme)),
    ...[false, true].map((arrow) => image(arrow ? bikeLaneArrowImage : bikeLaneImage, 18, 30,
      (context) => drawBikeLaneMark(context, mapPalette(theme).bikeLaneMark, arrow))),
    ...pavedSurfaces.map((surface) => image(pavingImage(surface), paving[surface].width, paving[surface].height,
      (context) => paving[surface].draw(context, surfaces[surface][1]))),
  ];
}
