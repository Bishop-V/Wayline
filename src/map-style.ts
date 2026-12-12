import { DARK, LIGHT, layers } from '@protomaps/basemaps';
import type { LegacyFilterSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { hiddenTrailKinds, labelPriority, mainRoadKinds, mapDetail, roadBands, roadLabelSpacing, sidewalkKinds, trailKinds } from './map-detail';
import { asset, basemapArchive } from './region';
import { neighbourhoodKinds } from './areas';

export type Theme = 'light' | 'dark';

export const campusKinds = ['college', 'university'];
export const neighbourhoodFilter = [
  'all', ['in', ['get', 'kind'], ['literal', neighbourhoodKinds]], ['has', 'name'],
] satisfies ExpressionSpecification;
const localRoadLayer = /^roads_(?:(?:tunnels|bridges)_)?minor(?:_casing)?$/;
const otherRoadLayer = /^roads_(?:(?:tunnels|bridges)_)?other(?:_casing)?$/;
const accessRoadLayer = /^roads_minor_service(?:_casing)?$/;
const localRoad: LegacyFilterSpecification = ['all', ['==', 'kind', 'minor_road'], ['!=', 'kind_detail', 'service']];
const accessRoad: LegacyFilterSpecification = ['any', ['==', 'kind', 'other'],
  ['all', ['==', 'kind', 'minor_road'], ['==', 'kind_detail', 'service']]];
const publicPath: LegacyFilterSpecification = ['all', ['==', 'kind', 'path'], ['!in', 'kind_detail', ...hiddenTrailKinds]];
const trailDetail: LegacyFilterSpecification = ['any', ['in', 'kind_detail', ...trailKinds],
  ['all', ['!=', 'kind_detail', 'steps'], ['has', 'name'], ['!=', 'name', '']]];
const trail: LegacyFilterSpecification = ['all', publicPath, trailDetail];
const walkway: LegacyFilterSpecification = ['all', publicPath, ['none', trailDetail]];
const sidewalk: LegacyFilterSpecification = ['all', ['==', 'kind', 'path'], ['in', 'kind_detail', ...sidewalkKinds]];

function roadLayers(layer: LayerSpecification): LayerSpecification[] {
  if (layer.type !== 'line' && layer.type !== 'symbol') return [layer];
  const { id } = layer;
  const filter = layer.filter as LegacyFilterSpecification;
  function band(suffix: string, zoom: number, membership: LegacyFilterSpecification, base = filter): LayerSpecification {
    return { ...layer, id: id + suffix, minzoom: Math.max(layer.minzoom ?? 0, zoom),
      filter: ['all', base, membership] } as LayerSpecification;
  }
  if (id === 'roads_oneway') {
    const oneway: LegacyFilterSpecification = ['==', 'oneway', 'yes'];
    return [
      band('', 16, ['in', 'kind', ...mainRoadKinds], oneway),
      band('_local', roadBands.local.arrowZoom, localRoad, oneway),
      band('_access', roadBands.access.arrowZoom, accessRoad, oneway),
    ];
  }
  if (id === 'roads_labels_minor') return [
    band('', roadBands.local.labelZoom, localRoad),
    band('_trail', roadBands.trail.labelZoom, trail),
    band('_access', roadBands.access.labelZoom, accessRoad),
  ];
  if (id === 'roads_labels_major') return [
    band('', 11, ['==', 'kind', 'major_road']),
    band('_highway', 11, ['==', 'kind', 'highway']),
  ];
  if (accessRoadLayer.test(id) && layer.type === 'line') return [{
    ...layer, minzoom: roadBands.access.zoom,
    paint: { ...layer.paint, 'line-opacity': 0.72,
      ...(id.endsWith('_casing') ? { 'line-gap-width': 3 } : { 'line-width': 3 }) },
  }];
  if (localRoadLayer.test(id)) return [
    band('', roadBands.local.zoom, localRoad),
    ...(id === 'roads_minor' || id === 'roads_minor_casing' ? [] : [band('_access', roadBands.access.zoom, accessRoad)]),
  ];
  if (otherRoadLayer.test(id)) return [
    band('', roadBands.access.zoom, accessRoad),
    band('_path', roadBands.trail.zoom, trail),
    band('_walkway', roadBands.walkway.zoom, walkway),
    band('_sidewalk', roadBands.sidewalk.zoom, sidewalk),
  ];
  return [layer];
}

const symbolPriority: Record<string, number> = {
  places_country: labelPriority.locality,
  places_region: labelPriority.locality,
  places_locality: labelPriority.locality,
  roads_shields: labelPriority.highway,
  roads_labels_major_highway: labelPriority.highway,
  places_subplace: labelPriority.neighbourhood,
  roads_labels_major: labelPriority.arterial,
  pois: labelPriority.landmark,
  roads_labels_minor: labelPriority.localStreet,
  roads_labels_minor_trail: labelPriority.trail,
  roads_labels_minor_access: labelPriority.access,
  address_label: labelPriority.address,
  roads_oneway: labelPriority.arrow,
  roads_oneway_local: labelPriority.arrow,
  roads_oneway_access: labelPriority.arrow,
};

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
  major: '#dfe7ef',
  major_casing_early: '#b8c6d5',
  major_casing_late: '#b8c6d5',
  highway: '#d0dbe7',
  highway_casing_early: '#aab8c8',
  highway_casing_late: '#aab8c8',
  bridges_minor: '#ffffff',
  bridges_minor_casing: '#dfe4e9',
  bridges_link: '#f3f6f9',
  bridges_link_casing: '#cfd7e0',
  bridges_major: '#dfe7ef',
  bridges_major_casing: '#b8c6d5',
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
  campus: '#1d1e1d',
  campusEdge: '#2d302d',
  buildings: '#353735',
  buildingEdge: '#555855',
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
export const areaLabelHoverColor = (theme: Theme) => theme === 'dark' ? '#82baff' : '#075cc7';

const featureZoom: Record<string, number> = {
  roads_rail: mapDetail.rail,
  landuse_industrial: mapDetail.industrial,
  landuse_pedestrian: mapDetail.pedestrianArea,
  places_subplace: mapDetail.neighbourhood,
  address_label: mapDetail.address,
};

export function mapStyle(theme: Theme): StyleSpecification {
  const palette = mapPalette(theme);
  const basemapLayers = layers('basemap', palette, { lang: 'en' });
  for (const layer of basemapLayers) {
    if (featureZoom[layer.id] !== undefined) layer.minzoom = featureZoom[layer.id];
    if (layer.id === 'landuse_school' && layer.type === 'fill') {
      layer.paint = {
        'fill-color': ['match', ['get', 'kind'], campusKinds, palette.campus, palette.school],
        'fill-outline-color': ['match', ['get', 'kind'], campusKinds, palette.campusEdge, palette.school],
      };
    }
    if (layer.id === 'buildings' && layer.type === 'fill') {
      layer.minzoom = mapDetail.building;
      layer.paint = {
        'fill-color': palette.buildings,
        'fill-outline-color': palette.buildingEdge,
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], mapDetail.building, 0.2, 15, 0.4, 16, 0.76, 18, 0.94],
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
    if (layer.id === 'pois') {
      if (layer.filter) layer.filter = ['all', layer.filter as ExpressionSpecification, ['!=', ['get', 'kind'], 'building']];
      layer.layout['symbol-sort-key'] = ['number', ['get', 'min_zoom'], 24];
      // The renderer installs Wayline's pin images before assigning them to the layer.
      delete layer.layout['icon-image'];
      layer.layout['icon-anchor'] = 'bottom';
      delete layer.layout['text-offset'];
      delete layer.layout['text-variable-anchor'];
      layer.layout['text-variable-anchor-offset'] = ['case', ['==', ['get', 'kind'], 'park'],
        ['literal', ['center', [0, 0]]],
        ['literal', ['left', [1.5, -1.45], 'right', [-1.5, -1.45], 'top', [0, 0.3]]]];
    }
    if (layer.id === 'roads_shields') layer.layout['symbol-spacing'] = [
      'interpolate', ['linear'], ['zoom'], 11, roadLabelSpacing.shield.overview, 14, roadLabelSpacing.shield.detail,
    ];
    if (layer.id === 'roads_labels_minor') {
      layer.minzoom = roadBands.local.labelZoom;
      layer.layout['text-size'] = 11;
      layer.layout['symbol-spacing'] = 325;
    }
    if (layer.id === 'roads_labels_major') layer.layout['symbol-spacing'] = [
      'interpolate', ['linear'], ['zoom'], 11, roadLabelSpacing.major.overview, 14, roadLabelSpacing.major.detail,
    ];
    if (layer.id === 'places_locality' || layer.id === 'places_subplace') {
      const labelColor = layer.id === 'places_locality' ? palette.city_label : palette.subplace_label;
      layer.paint = {
        ...layer.paint,
        'text-color': ['case', ['boolean', ['feature-state', 'hover'], false], areaLabelHoverColor(theme), labelColor],
      };
    }
    if (layer.id === 'places_subplace') {
      layer.filter = neighbourhoodFilter;
      layer.layout['text-field'] = ['get', 'name'];
      layer.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 11, 10, 13, 13, 15, 14, 18, 15];
      layer.layout['text-letter-spacing'] = 0.025;
      layer.layout['text-max-width'] = 16;
      layer.layout['text-padding'] = 4;
    }
  }
  const styled = basemapLayers.flatMap((layer): LayerSpecification[] => {
    if (layer.id === 'buildings' && layer.type === 'fill') return [
      { ...layer, filter: ['==', 'kind', 'building'] },
      { ...layer, id: 'building_parts', minzoom: mapDetail.buildingPart, filter: ['==', 'kind', 'building_part'] },
    ];
    return roadLayers(layer);
  });
  return {
    version: 8,
    glyphs: asset('fonts/{fontstack}/{range}.pbf').replaceAll('%7B', '{').replaceAll('%7D', '}'),
    sprite: asset('sprites/' + theme),
    sources: { basemap: { type: 'vector', url: 'pmtiles://' + basemapArchive } },
    layers: [
      ...styled.filter(layer => layer.type !== 'symbol'),
      // MapLibre places symbols from the top of the style stack first.
      ...styled.filter(layer => layer.type === 'symbol').sort((a, b) =>
        (symbolPriority[b.id] ?? labelPriority.water) - (symbolPriority[a.id] ?? labelPriority.water)),
    ],
  };
}
