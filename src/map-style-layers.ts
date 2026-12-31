// Rail filtering and basemap POI filtering/ranking shared by the web and native map styles.
import type { ExpressionSpecification, SymbolLayerSpecification } from 'maplibre-gl';
import type { mapPalette } from './map-palette';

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
