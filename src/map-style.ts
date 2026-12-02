import { DARK, LIGHT, layers } from '@protomaps/basemaps';
import type { StyleSpecification } from 'maplibre-gl';
import region from '../config/region.json';
import { asset } from './region';

export type Theme = 'light' | 'dark';

const day = {
  ...LIGHT,
  background: '#eeeae0',
  earth: '#f2eee4',
  water: '#9fcacc',
  park_a: '#dce6ce',
  park_b: '#bdd7b4',
  wood_a: '#d1dec9',
  wood_b: '#abc8a4',
  scrub_a: '#e1e5d5',
  pedestrian: '#ede4d8',
  buildings: '#ded6c8',
  minor_casing: '#e6e0d4',
  major: '#fdfbf3',
  highway: '#f8eccd',
  highway_casing_late: '#dfd0ad',
  bridges_highway: '#f8eccd',
  roads_label_major: '#695c4f',
  city_label: '#2c3e36',
  subplace_label: '#546458',
};

const night = {
  ...DARK,
  background: '#152a2b',
  earth: '#192f30',
  water: '#254951',
  park_a: '#2b463d',
  park_b: '#365b4b',
  buildings: '#344646',
  city_label: '#d8eddf',
};

export const mapPalette = (theme: Theme) => theme === 'dark' ? night : day;

export function mapStyle(theme: Theme): StyleSpecification {
  const basemapLayers = layers('basemap', mapPalette(theme), { lang: 'en' });
  for (const layer of basemapLayers) {
    if (layer.type === 'symbol' && layer.layout?.['text-font']) {
      layer.layout['text-font'] = ['Noto Sans Regular'];
    }
  }
  return {
    version: 8,
    glyphs: asset('fonts/{fontstack}/{range}.pbf').replaceAll('%7B', '{').replaceAll('%7D', '}'),
    sprite: asset('sprites/' + theme),
    sources: { basemap: { type: 'vector', url: 'pmtiles://' + asset(region.archive) } },
    layers: basemapLayers,
  };
}
