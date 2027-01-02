// Rail filtering and basemap POI filtering/ranking shared by the web and native map styles.
import type { ExpressionSpecification, SymbolLayerSpecification } from 'maplibre-gl';
import { areaLabelHoverColor } from './map-palette';
import type { mapPalette, Theme } from './map-palette';
import { roadBands, roadLabelSpacing } from './map-detail';

const undergroundRail: ExpressionSpecification = ['any',
  ['has', 'is_tunnel'],
  ['<', ['coalesce', ['get', 'layer'], 0], 0],
  ['all', ['==', ['get', 'kind_detail'], 'subway'], ['!', ['has', 'is_bridge']]],
];

/** Surface and elevated rail tracks only; underground tunnels and subways never cut across city streets. */
export function railFilter(): ExpressionSpecification {
  const surface: ExpressionSpecification = ['!', undergroundRail];
  const mainOnly: ExpressionSpecification = ['!', ['has', 'service']];
  return ['all', ['==', ['get', 'kind'], 'rail'], surface, ['step', ['zoom'], mainOnly, 14, true]];
}

/** Park and protected-area kinds shown as centred green titles with no pin icon on the basemap. */
export const parkAreaKinds = ['park', 'national_park', 'nature_reserve', 'protected_area'];

const naturePoiKinds = [...parkAreaKinds, 'beach', 'forest', 'marina', 'peak', 'zoo', 'garden', 'bench'];
const transitPoiKinds = ['aerodrome', 'station', 'bus_stop', 'ferry_terminal'];
const civicPoiKinds = ['stadium', 'university', 'library', 'school', 'animal', 'toilets', 'drinking_water', 'post_office', 'townhall'];
const foodPoiKinds = ['restaurant', 'fast_food', 'cafe', 'bar'];
const shopPoiKinds = ['supermarket', 'convenience', 'books', 'beauty', 'electronics', 'clothes'];
const sightPoiKinds = ['attraction', 'museum', 'theatre', 'artwork'];
const allowedPoiKinds = [...naturePoiKinds, ...transitPoiKinds, ...civicPoiKinds, ...foodPoiKinds, ...shopPoiKinds, ...sightPoiKinds];

const majorParkKinds = [...parkAreaKinds, 'forest'];
const primaryLandmarkKinds = ['aerodrome', 'station', 'ferry_terminal', 'university', 'stadium'];
const secondaryLandmarkKinds = ['museum', 'attraction', 'theatre', 'library', 'townhall', 'peak', 'beach', 'marina'];
const innerParkPoiKinds = ['zoo', 'garden'];
const minorPoiKinds = ['bench', 'toilets', 'drinking_water', 'animal', 'artwork'];
const yieldingPoiKinds = [...innerParkPoiKinds, 'bus_stop', 'convenience', 'beauty', 'electronics', ...minorPoiKinds];

const kindIn = (kinds: string[]): ExpressionSpecification => ['in', ['get', 'kind'], ['literal', kinds]];

/** Keeps national parks visible and holds back minor interior POIs until street zooms. */
export function poiFilter(): ExpressionSpecification {
  const namedBench: ExpressionSpecification = ['any', ['has', 'name'], ['!=', ['get', 'kind'], 'bench']];
  const minorZoom: ExpressionSpecification = ['any', ['>=', ['zoom'], 16], ['!', kindIn(minorPoiKinds)]];
  const innerParkZoom: ExpressionSpecification = ['any', ['>=', ['zoom'], 14], ['!', kindIn(innerParkPoiKinds)]];
  return ['all', kindIn(allowedPoiKinds), ['>=', ['zoom'], ['coalesce', ['get', 'min_zoom'], 0]], namedBench, innerParkZoom, minorZoom];
}

/** Places major parks and landmarks ahead of minor interior POIs so parks keep their names. */
export function poiSortKey(): ExpressionSpecification {
  return ['+', ['number', ['get', 'min_zoom'], 24], ['case',
    kindIn(majorParkKinds), -4,
    kindIn(primaryLandmarkKinds), -3,
    kindIn(secondaryLandmarkKinds), -1,
    kindIn(yieldingPoiKinds), 4,
    0]];
}

function poiTextColor(palette: ReturnType<typeof mapPalette>): ExpressionSpecification {
  const pois = palette.pois!;
  return ['case',
    kindIn(naturePoiKinds), pois.green,
    kindIn(transitPoiKinds), pois.lapis,
    kindIn(civicPoiKinds), pois.slategray,
    kindIn(shopPoiKinds), pois.blue,
    kindIn(foodPoiKinds), pois.tangerine,
    kindIn(sightPoiKinds), pois.pink,
    palette.background];
}

/** Configures the basemap `pois` layer filter, priority, colours, and web pin layout. */
export function stylePoiLayer(layer: SymbolLayerSpecification, palette: ReturnType<typeof mapPalette>, webPins: boolean): void {
  layer.filter = poiFilter();
  layer.layout = { ...layer.layout, 'symbol-sort-key': poiSortKey() };
  layer.paint = { ...layer.paint, 'text-color': poiTextColor(palette) };
  if (!webPins) return;
  delete layer.layout['icon-image'];
  delete layer.layout['text-offset'];
  delete layer.layout['text-variable-anchor'];
  layer.layout['icon-anchor'] = 'bottom';
  layer.layout['text-size'] = 13;
  layer.layout['text-variable-anchor-offset'] = ['case', kindIn(parkAreaKinds),
    ['literal', ['center', [0, 0]]],
    ['literal', ['left', [1.5, -1.45], 'right', [-1.5, -1.45], 'top', [0, 0.3]]]];
}

const hasDigit: ExpressionSpecification = ['any', ...'0123456789'.split('').map((digit): ExpressionSpecification =>
  ['!=', ['index-of', digit, ['get', 'shield_text']], -1])];

/** Shows numbered highway shields from zoom 6, prioritized by road class and free of non-numeric letter noise. */
export function styleShieldLayer(layer: SymbolLayerSpecification): void {
  const majorOverview: ExpressionSpecification = ['any', ['>=', ['zoom'], 8],
    ['==', ['get', 'kind'], 'highway'], ['==', ['get', 'kind_detail'], 'trunk']];
  layer.minzoom = 6;
  layer.filter = ['all', kindIn(['highway', 'major_road']), ['has', 'shield_text'],
    ['<=', ['length', ['get', 'shield_text']], 5], hasDigit, majorOverview];
  layer.layout = {
    ...layer.layout,
    'symbol-sort-key': ['case', ['==', ['get', 'kind'], 'highway'], 0, ['==', ['get', 'kind_detail'], 'trunk'], 1, 2],
    'symbol-spacing': ['interpolate', ['linear'], ['zoom'],
      6, roadLabelSpacing.shield.far, 11, roadLabelSpacing.shield.overview, 14, roadLabelSpacing.shield.detail],
    'text-size': ['interpolate', ['linear'], ['zoom'], 6, 9, 10, 10],
    'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.9, 10, 1],
  };
}

/**
 * The basemap numbers no road below zoom 7, so at province zoom the shields come from the main roads archive:
 * motorways before trunk roads, as closer in, and then the lowest numbers. An archive built before it carried route
 * numbers has none.
 */
export function provinceShieldLayer(shields: SymbolLayerSpecification, source: string): SymbolLayerSpecification {
  return {
    ...shields, id: 'roads_shields_province', source, 'source-layer': 'shields', minzoom: 6, maxzoom: 7,
    filter: ['all', ['has', 'shield_text'], hasDigit],
    layout: { ...shields.layout, 'symbol-sort-key': ['+', ['case', ['==', ['get', 'kind'], 'highway'], 0, 10000],
      ['to-number', ['get', 'shield_text'], 9999]] },
  };
}

/** Places larger metro cities ahead of smaller suburban townships at regional zooms. */
export function localitySortKey(): ExpressionSpecification {
  return ['case',
    ['has', 'population_rank'], ['-', 20, ['number', ['get', 'population_rank'], 0]],
    ['has', 'sort_key'], ['number', ['get', 'sort_key'], 24],
    ['number', ['get', 'min_zoom'], 24]];
}

function hoverTextColor(theme: Theme, base: string): ExpressionSpecification {
  return ['case', ['boolean', ['feature-state', 'hover'], false], areaLabelHoverColor(theme), base];
}

function styleLocalityLayer(layer: SymbolLayerSpecification, theme: Theme, color: string): void {
  const layout = layer.layout!;
  layer.maxzoom = roadBands.local.labelZoom;
  layer.paint = { ...layer.paint, 'text-color': hoverTextColor(theme, color) };
  layout['symbol-sort-key'] = localitySortKey();
  delete layout['icon-image'];
  delete layout['icon-size'];
  delete layout['icon-padding'];
  delete layout['text-radial-offset'];
  layout['text-variable-anchor'] = ['center'];
}

function styleSubplaceLayer(
  layer: SymbolLayerSpecification, theme: Theme, color: string, filter: ExpressionSpecification,
): void {
  const layout = layer.layout!;
  layer.filter = filter;
  layer.paint = { ...layer.paint, 'text-color': hoverTextColor(theme, color) };
  layout['text-field'] = ['get', 'name'];
  layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 11, 10, 13, 12, 15, 13, 18, 14];
  layout['text-letter-spacing'] = 0.04;
  layout['text-max-width'] = 16;
  layout['text-padding'] = 12;
}

/** Styles region, locality, and neighbourhood symbol layers. */
export function stylePlaceLayer(
  layer: SymbolLayerSpecification, theme: Theme, palette: ReturnType<typeof mapPalette>, neighbourhoodFilter: ExpressionSpecification,
): void {
  if (layer.id === 'places_region') {
    layer.maxzoom = 8;
    layer.layout!['text-padding'] = 4;
  } else if (layer.id === 'places_locality') {
    styleLocalityLayer(layer, theme, palette.city_label);
  } else if (layer.id === 'places_subplace') {
    styleSubplaceLayer(layer, theme, palette.subplace_label, neighbourhoodFilter);
  }
}
