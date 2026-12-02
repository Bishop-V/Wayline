import { DARK, LIGHT, layers } from '@protomaps/basemaps';
import type { LegacyFilterSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { StyleSpecification } from 'maplibre-gl';
import region from '../config/region.json';
import { asset } from './region';

export type Theme = 'light' | 'dark';

export const buildingMinZoom = 15;
export const footpathMinZoom = 16;
export const campusKinds = ['college', 'university'];
export const neighbourhoodKinds = ['suburb', 'neighbourhood', 'quarter', 'macrohood'];
const footpathLayers = new Set([
  'roads_other', 'roads_tunnels_other', 'roads_tunnels_other_casing',
  'roads_bridges_other', 'roads_bridges_other_casing', 'roads_labels_minor',
]);

const day = {
  ...LIGHT,
  background: '#edf0f2',
  earth: '#edf0f2',
  water: '#a1d5ef',
  park_a: '#d8efdd',
  park_b: '#c3e7ce',
  wood_a: '#cde8d7',
  wood_b: '#b1d9c0',
  scrub_a: '#e3eee0',
  scrub_b: '#d2e8d7',
  pedestrian: '#e8ecf0',
  school: '#e9e3f3',
  campus: '#f1eee6',
  campusEdge: '#c9c5b6',
  hospital: '#f1e2e3',
  industrial: '#e1e6ec',
  buildings: '#d5dbe2',
  buildingEdge: '#b7c1cc',
  footpath: '#779688',
  minor_a: '#f7f9fa',
  minor_b: '#ffffff',
  minor_casing: '#dfe4e9',
  link: '#f3f6f9',
  link_casing: '#cfd7e0',
  major: '#f9fafc',
  major_casing_early: '#cbd4de',
  major_casing_late: '#cbd4de',
  highway: '#d0dbe7',
  highway_casing_early: '#aab8c8',
  highway_casing_late: '#aab8c8',
  bridges_minor: '#ffffff',
  bridges_minor_casing: '#dfe4e9',
  bridges_link: '#f3f6f9',
  bridges_link_casing: '#cfd7e0',
  bridges_major: '#f9fafc',
  bridges_major_casing: '#cbd4de',
  bridges_highway: '#d0dbe7',
  bridges_highway_casing: '#aab8c8',
  roads_label_major: '#465160',
  roads_label_minor: '#5b6673',
  ocean_label: '#346a88',
  city_label: '#2c3742',
  city_label_halo: '#f5f7f9',
  subplace_label: '#4f5b67',
  subplace_label_halo: '#edf0f2',
  landcover: {
    grassland: '#d9eddb',
    barren: '#f0ede5',
    urban_area: '#edf0f2',
    farmland: '#e0edd9',
    glacier: '#f7fafc',
    scrub: '#dcebdd',
    forest: '#c1dfcd',
  },
};

const night = {
  ...DARK,
  background: '#191a19',
  earth: '#191a19',
  water: '#0f2f5e',
  park_a: '#334034',
  park_b: '#334034',
  wood_a: '#29342a',
  wood_b: '#29342a',
  scrub_a: '#2d382e',
  scrub_b: '#2d382e',
  school: '#24232b',
  campus: '#2c2d2b',
  campusEdge: '#484b43',
  buildings: '#252625',
  buildingEdge: '#535951',
  footpath: '#64776a',
  other: '#282825',
  minor_service: '#292926',
  minor_a: '#333330',
  minor_b: '#2e2e2b',
  bridges_other: '#282825',
  bridges_minor: '#2e2e2b',
  link: '#4d3b2c',
  major: '#4d3b2c',
  highway: '#5b4533',
  major_casing_early: '#34291f',
  major_casing_late: '#34291f',
  highway_casing_early: '#382b21',
  highway_casing_late: '#382b21',
  bridges_link: '#4d3b2c',
  bridges_major: '#4d3b2c',
  bridges_highway: '#5b4533',
  railway: '#373640',
  boundaries: '#53544e',
  roads_label_minor: '#a5a39f',
  roads_label_major: '#c0bcb5',
  ocean_label: '#95adc8',
  subplace_label: '#c0bfbc',
  subplace_label_halo: '#191a19',
  city_label: '#deddd8',
  state_label: '#a5a39f',
  address_label: '#999893',
  landcover: {
    grassland: '#334034',
    barren: '#262624',
    urban_area: '#191a19',
    farmland: '#282d24',
    glacier: '#2b2b2b',
    scrub: '#2d382e',
    forest: '#29342a',
  },
};

export const mapPalette = (theme: Theme) => theme === 'dark' ? night : day;

export function mapStyle(theme: Theme): StyleSpecification {
  const palette = mapPalette(theme);
  const basemapLayers = layers('basemap', palette, { lang: 'en' });
  for (const layer of basemapLayers) {
    if (layer.id === 'landuse_school' && layer.type === 'fill') {
      layer.paint = {
        'fill-color': ['match', ['get', 'kind'], campusKinds, palette.campus, palette.school],
        'fill-outline-color': ['match', ['get', 'kind'], campusKinds, palette.campusEdge, palette.school],
      };
    }
    if (layer.id === 'buildings' && layer.type === 'fill') {
      layer.minzoom = buildingMinZoom;
      layer.paint = {
        'fill-color': palette.buildings,
        'fill-outline-color': palette.buildingEdge,
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0.4, 16, 0.76, 18, 0.94],
      };
    }
    if (layer.id === 'roads_other' && layer.type === 'line') {
      layer.paint = {
        'line-color': ['match', ['get', 'kind'], 'path', palette.footpath, palette.other],
        'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 14, 0.5,
          17, ['match', ['get', 'kind'], 'path', 1.35, 3], 20, ['match', ['get', 'kind'], 'path', 3, 12]],
      };
    }
    if (layer.type !== 'symbol' || !layer.layout?.['text-font']) continue;
    layer.layout['text-font'] = ['Noto Sans Regular'];
    if (layer.id === 'roads_labels_minor') {
      layer.layout['text-size'] = 11;
      layer.layout['symbol-spacing'] = 300;
    }
    if (layer.id === 'roads_labels_major') layer.layout['symbol-spacing'] = 325;
    if (layer.id === 'places_subplace') {
      layer.filter = ['all', ['in', ['get', 'kind'], ['literal', neighbourhoodKinds]], ['has', 'name']];
      layer.layout['text-field'] = ['get', 'name'];
      layer.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 11, 10, 13, 13, 15, 14, 18, 15];
      layer.layout['text-letter-spacing'] = 0.025;
      layer.layout['text-max-width'] = 16;
      layer.layout['text-padding'] = 4;
    }
  }
  return {
    version: 8,
    glyphs: asset('fonts/{fontstack}/{range}.pbf').replaceAll('%7B', '{').replaceAll('%7D', '}'),
    sprite: asset('sprites/' + theme),
    sources: { basemap: { type: 'vector', url: 'pmtiles://' + asset(region.archive) } },
    layers: basemapLayers.flatMap((layer): StyleSpecification['layers'] => {
      if ((layer.type !== 'line' && layer.type !== 'symbol') || !layer.filter || !footpathLayers.has(layer.id)) return [layer];
      // Protomaps defines these road filters using legacy property comparisons.
      const filter = layer.filter as LegacyFilterSpecification;
      return [
        { ...layer, filter: ['all', filter, ['!=', 'kind', 'path']] },
        { ...layer, id: `${layer.id}_path`, minzoom: footpathMinZoom, filter: ['all', filter, ['==', 'kind', 'path']] },
      ];
    }),
  };
}
