// The editor's map layers: colours and drawing order for the OpenStreetMap data being edited.
// Kept apart from editor-map.ts so tests can check them without a browser.
import type { LayerSpecification } from 'maplibre-gl';
import type { Theme } from '../map-style';

/** Map data loads, and is drawn, at this zoom and closer, a small square at a time, as in iD. */
export const editZoom = 16;

const colors = {
  light: {
    wash: '#ffffff', major: '#f0a63a', majorCase: '#a15c12', minor: '#ffffff', minorCase: '#7b828a', path: '#d2553c',
    rail: '#5d6166', water: '#3f8fd9', barrier: '#8c6a4a', power: '#8a5fbf', other: '#6f7780', untagged: '#9aa1a8',
    building: '#c7a98c', green: '#5bb062', parking: '#8b97a3', landuse: '#9aa3ab', areaOther: '#a084cf',
    point: '#007687', vertex: '#ffffff', vertexEdge: '#3c4146', select: '#00b3c7', hover: '#8fdbe4',
  },
  dark: {
    wash: '#111111', major: '#e49a32', majorCase: '#5a3305', minor: '#d6d9dc', minorCase: '#1b1d1f', path: '#ff7a5c',
    rail: '#a3a8ae', water: '#5aa6ee', barrier: '#c19a72', power: '#b48ce6', other: '#9aa1a8', untagged: '#6f7780',
    building: '#a68a70', green: '#62b56a', parking: '#7d8994', landuse: '#7d858c', areaOther: '#a991d8',
    point: '#77d0dc', vertex: '#1d1d1d', vertexEdge: '#e6e6e6', select: '#3fd6e8', hover: '#2a7f89',
  },
};

function match(property: string, values: Record<string, string>, fallback: string) {
  return ['match', ['get', property], ...Object.entries(values).flat(), fallback] as unknown as string;
}

/**
 * The editor's own layers, in drawing order. The faded wash covers the whole map; everything that can be edited
 * starts at the edit zoom, so zooming out leaves only the basemap and the "Zoom in" prompt, as in iD.
 */
export function editorLayers(theme: Theme): LayerSpecification[] {
  const c = colors[theme];
  const layers: LayerSpecification[] = [];
  const add = (layer: LayerSpecification) => layers.push(layer.id === 'editor-wash' ? layer : { ...layer, minzoom: Math.max(layer.minzoom ?? 0, editZoom) });
  add({ id: 'editor-wash', type: 'fill', source: 'editor-wash', paint: { 'fill-color': c.wash, 'fill-opacity': 0.45 } });
  const areaColor = match('cls', { building: c.building, green: c.green, water: c.water, parking: c.parking, landuse: c.landuse, untagged: c.untagged }, c.areaOther);
  add({ id: 'editor-area-fill', type: 'fill', source: 'editor-areas', paint: {
    'fill-color': areaColor,
    'fill-opacity': ['case', ['boolean', ['get', 'selected'], false], 0.42, ['match', ['get', 'cls'], 'landuse', 0.08, 'building', 0.38, 0.24]],
  } });
  add({ id: 'editor-area-select', type: 'line', source: 'editor-areas',
    filter: ['any', ['get', 'selected'], ['get', 'hovered']],
    paint: { 'line-color': ['case', ['get', 'selected'], c.select, c.hover], 'line-width': 7, 'line-opacity': 0.75 } });
  add({ id: 'editor-area-edge', type: 'line', source: 'editor-areas', paint: { 'line-color': areaColor, 'line-width': 2 } });
  add({ id: 'editor-line-select', type: 'line', source: 'editor-lines', filter: ['any', ['get', 'selected'], ['get', 'hovered']],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['case', ['get', 'selected'], c.select, c.hover], 'line-width': 14, 'line-opacity': 0.75 } });
  add({ id: 'editor-line-casing', type: 'line', source: 'editor-lines', filter: ['in', ['get', 'cls'], ['literal', ['major', 'minor']]],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['match', ['get', 'cls'], 'major', c.majorCase, c.minorCase], 'line-width': ['match', ['get', 'cls'], 'major', 9, 7] } });
  add({ id: 'editor-line', type: 'line', source: 'editor-lines', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: {
    'line-color': match('cls', { major: c.major, minor: c.minor, path: c.path, rail: c.rail, water: c.water, barrier: c.barrier, power: c.power, untagged: c.untagged }, c.other),
    'line-width': ['match', ['get', 'cls'], 'major', 6, 'minor', 4.5, 'path', 2.5, 'rail', 2.5, 'water', 3, 2],
  } });
  // Paths and railways are dashed, as on most maps. Lines with no type of their own (usually part of an area's outline) stay plain.
  add({ id: 'editor-line-dash', type: 'line', source: 'editor-lines', filter: ['in', ['get', 'cls'], ['literal', ['path', 'rail']]],
    paint: { 'line-color': c.wash, 'line-width': 1.5, 'line-dasharray': [2, 2] } });
  add({ id: 'editor-draft', type: 'line', source: 'editor-draft',
    paint: { 'line-color': c.select, 'line-width': 3, 'line-dasharray': [1.5, 1.2] } });
  add({ id: 'editor-midpoints', type: 'circle', source: 'editor-midpoints', minzoom: 16, paint: {
    'circle-radius': 4.5, 'circle-color': c.vertex, 'circle-opacity': 0.9, 'circle-stroke-color': c.select, 'circle-stroke-width': 1.5,
  } });
  // Junctions and tagged corners of lines that aren't selected: small, and only when zoomed in close.
  add({ id: 'editor-vertices-quiet', type: 'circle', source: 'editor-vertices', minzoom: 18.5, filter: ['!', ['get', 'active']], paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 18.5, 2.5, 20, 3.5],
    'circle-color': ['case', ['get', 'tagged'], c.point, c.vertex],
    'circle-stroke-color': c.vertexEdge,
    'circle-stroke-width': 1,
  } });
  add({ id: 'editor-vertices', type: 'circle', source: 'editor-vertices', filter: ['get', 'active'], paint: {
    'circle-radius': ['case', ['get', 'selected'], 7, ['get', 'tagged'], 5.5, 4.5],
    'circle-color': ['case', ['get', 'selected'], c.select, ['get', 'tagged'], c.point, c.vertex],
    'circle-stroke-color': ['case', ['get', 'hovered'], c.select, c.vertexEdge],
    'circle-stroke-width': 1.5,
  } });
  add({ id: 'editor-points-halo', type: 'circle', source: 'editor-points', filter: ['any', ['get', 'selected'], ['get', 'hovered']],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 9, 19, 13], 'circle-color': ['case', ['get', 'selected'], c.select, c.hover], 'circle-opacity': 0.55 } });
  // Points grow as the map zooms in, so a street of shops isn't a wall of dots when zoomed out.
  add({ id: 'editor-points', type: 'circle', source: 'editor-points', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 3.5, 18, 5, 20, 7],
    'circle-color': ['case', ['get', 'tagged'], c.point, c.untagged],
    'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 16, 1, 19, 2],
  } });
  return layers;
}
