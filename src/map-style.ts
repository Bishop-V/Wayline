import { language_script_pairs, layers } from '@protomaps/basemaps';
import type { LegacyFilterSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { ExpressionSpecification, LayerSpecification, LineLayerSpecification, SymbolLayerSpecification, StyleSpecification } from 'maplibre-gl';
import { bikeLaneWidth, bridgeEdgeWidth, closeColorZooms, hiddenTrailKinds, labelPriority, laneCap, localEdgeFade, mainEdgeFade, mainRoadKinds, mapDetail, roadBands, roadCap, roadLabelSpacing, roadWidth, sidewalkKinds, sidewalkWidth, trailKinds, widthAt, widthGrowth, worldView } from './map-detail';
import type { WidthStops } from './map-detail';
import { asset, basemapArchive, mainRoadsArchive, sideStreetsArchive } from './region';
import { sideStreetsLayer, sideStreetsSource } from './side-streets';
import { neighbourhoodKinds } from './areas';
import { withShortStreetNames } from './street-names';
import {
  bridgePathKinds, cycleLineLayer, pathLayers, streetBridgeLayers, streetCycleMarkLayer, streetCycleSplitLayer, streetCyclePathLayers, streetGroundLayers, narrowUnderStreetTiles, streetPassageLayers, streetPathLayers, streetPathSurfaces, streetRailBedLayers, streetRailBridgeLayers, streetRailLayers, streetTilesSource,
  streetTilesSpec, streetTilesZoom, trailShare,
} from './street-tiles';
import { mapLabelLanguage } from './language';
import { mapDetailsSource, mapDetailsSourceSpec, parkingAisleLayer, parkingLayers, restroomLayer, trafficSignalLayer, onewayArrowImage } from './map-details';
import { microBumpLayers, microDetailGroundLayers, microDetailsSourceEntry, microDetailSymbolLayers } from './micro-details';
import { arrowClearLayers, streetMarkingLayers, streetMarkingsSource, streetMarkingsSourceSpec } from './street-markings';
import { farLotLayers, lotLayers, spotSignLayer, squareLayers } from './ground-areas';
import { footpathLayers, sidewalkLayers, surfaceLayers } from './path-style';
import { areaLabelHoverColor, labelGlow, mapPalette } from './map-palette';
import { provinceShieldLayer, railFilter, stylePlaceLayer, stylePoiLayer, styleShieldLayer } from './map-style-layers';
import type { Theme } from './map-palette';

export type { Theme };
export { areaLabelHoverColor, mapPalette };

export const campusKinds = ['college', 'university'];
export const neighbourhoodFilter = [
  'all', ['in', ['get', 'kind'], ['literal', neighbourhoodKinds]], ['has', 'name'],
] satisfies ExpressionSpecification;
/** The place kinds a label layer's filter lets through, read from the simple kind filters map styles use. */
export function filterKinds(filter: unknown): string[] | undefined {
  if (!Array.isArray(filter)) return;
  const [op, subject, ...values] = filter as unknown[];
  if (op === 'all') {
    for (const part of filter.slice(1)) {
      const kinds = filterKinds(part);
      if (kinds) return kinds;
    }
    return;
  }
  const strings = (list: unknown[]) => list.filter((value): value is string => typeof value === 'string');
  // Old-style filters: ['==', 'kind', 'locality'] and ['in', 'kind', 'neighbourhood', 'macrohood'].
  if (subject === 'kind') return op === '==' || op === 'in' ? strings(values) : undefined;
  // Expressions: ['==', ['get', 'kind'], 'locality'] and ['in', ['get', 'kind'], ['literal', [...]]].
  if (!Array.isArray(subject) || subject[0] !== 'get' || subject[1] !== 'kind') return;
  const [value] = values;
  if (op === '==' && typeof value === 'string') return [value];
  if (op === 'in' && Array.isArray(value) && value[0] === 'literal' && Array.isArray(value[1])) return strings(value[1]);
}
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
/** Paths for walking, named or not, which draw as a dotted band close in. Trails and bike paths stay lines. */
const footpath: LegacyFilterSpecification = ['all', publicPath, ['!in', 'kind_detail', ...trailKinds]];
const mappedFootpaths: LegacyFilterSpecification = ['all', ['!has', 'is_tunnel'], ['!has', 'is_bridge'], footpath];
const sidewalk: LegacyFilterSpecification = ['all', ['==', 'kind', 'path'], ['in', 'kind_detail', ...sidewalkKinds]];

/** From this zoom the minor ways in tunnels are left out. */
const closeStreetTunnels = 16;
const faintTunnel = 0.45;
/** Nothing belonging to a road in a tunnel or under a building is written or pointed over what covers it. */
const notTunnel: LegacyFilterSpecification = ['!has', 'is_tunnel'];
/** A bike path mapped beside a street under the street's own name, which the street's label already says. */
const streetBikeway: ExpressionSpecification = ['all', ['==', ['get', 'kind_detail'], 'cycleway'],
  ['any', ...[' Street', ' Avenue', ' Road', ' Drive', ' Boulevard'].map((ending): ExpressionSpecification =>
    ['==', ['slice', ['coalesce', ['get', 'name'], ''], -ending.length], ending])]];

/**
 * A station's own driveway or bus loop, mapped under the station's name. Its pin already says that name, so the
 * road goes unnamed. A street that only mentions a station, such as "Station Road", keeps its name.
 */
const stationDrive: ExpressionSpecification = ['all', ['==', ['get', 'kind_detail'], 'service'],
  ['any', ...[' Station', ' Bus Loop', ' Bus Terminal'].map((ending): ExpressionSpecification =>
    ['==', ['slice', ['coalesce', ['get', 'name'], ''], -ending.length], ending])]];

const squareEnds = <Layer extends LayerSpecification>(layer: Layer): Layer =>
  ({ ...layer, layout: { ...layer.layout, 'line-cap': laneCap } });

/**
 * Trails close in, without the named footpaths, which are bands there.
 */
function closeTrails(layer: LayerSpecification): LayerSpecification {
  const isBand: ExpressionSpecification = ['!', ['in', ['get', 'kind_detail'], ['literal', trailKinds]]];
  return { ...layer, paint: { ...layer.paint, 'line-opacity': ['step', ['zoom'], 1, roadBands.sidewalk.zoom, ['case', isBand, 0, 1]] } } as LayerSpecification;
}

/**
 * Unnamed walkways before they become dotted bands: a pale line, so a park shows its paths and the short
 * ones between a town's buildings don't stand out as green scraps.
 */
function townWalkway(layer: LayerSpecification, palette: ReturnType<typeof mapPalette>): LayerSpecification {
  return { ...layer, maxzoom: roadBands.sidewalk.zoom,
    ...(layer.id.includes('_casing') ? {} : { paint: { ...layer.paint, 'line-color': palette.walkway } }) } as LayerSpecification;
}

function roadLayers(layer: LayerSpecification, palette: ReturnType<typeof mapPalette>): LayerSpecification[] {
  if (layer.type !== 'line' && layer.type !== 'symbol') return [layer];
  const { id } = layer;
  const filter = layer.filter as LegacyFilterSpecification;
  function band(suffix: string, zoom: number, membership: LegacyFilterSpecification, base = filter): LayerSpecification {
    return { ...layer, id: id + suffix, minzoom: Math.max(layer.minzoom ?? 0, zoom),
      filter: ['all', base, membership] } as LayerSpecification;
  }
  if (id === 'roads_oneway') {
    // The ground's arrows are drawn under the bridges and a bridge's own over them, so none shows through a deck.
    const arrows = (suffix: string, bridge: LegacyFilterSpecification) => {
      const oneway: LegacyFilterSpecification = ['all', ['==', 'oneway', 'yes'], notTunnel, bridge];
      return [
        band(suffix, 16, ['in', 'kind', ...mainRoadKinds], oneway),
        band('_local' + suffix, roadBands.local.arrowZoom, localRoad, oneway),
        band('_access' + suffix, roadBands.access.arrowZoom, accessRoad, oneway),
      ];
    };
    return [...arrows('', ['!has', 'is_bridge']), ...arrows('_bridge', ['has', 'is_bridge'])];
  }
  // Paths and trails keep their own name colours; streets and lanes turn white close in.
  const street = (named: LayerSpecification) => closeLabel(named, palette);
  if (id === 'roads_labels_minor') return [
    street(band('', roadBands.local.labelZoom, ['all', localRoad, notTunnel])),
    band('_trail', roadBands.trail.labelZoom, ['all', trail, notTunnel]),
    street(band('_access', roadBands.access.labelZoom, ['all', accessRoad, notTunnel])),
  ];
  if (id === 'roads_labels_major') return [
    street(band('', 11, ['all', ['==', 'kind', 'major_road'], notTunnel])),
    street(band('_highway', 11, ['==', 'kind', 'highway'])),
  ];
  // Service roads and driveways draw like parking aisles: one flat colour and width, with no edge, as on Google Maps.
  if (accessRoadLayer.test(id) && layer.type === 'line') return id.endsWith('_casing') ? [] : [{
    ...squareEnds(layer), minzoom: roadBands.access.zoom, paint: { ...layer.paint, 'line-width': widthCurve(roadWidth.service) },
  }];
  if (localRoadLayer.test(id)) {
    const isBridgeOrTunnel = stackedRoad.test(id);
    if (!isBridgeOrTunnel) return [band('', roadBands.local.zoom, localRoad)];
    if (id.endsWith('_casing')) return [band('', roadBands.local.zoom, localRoad)];
    const accessBand = band('_access', roadBands.access.zoom, accessRoad) as LineLayerSpecification;
    const styledAccess: LineLayerSpecification = {
      ...squareEnds(accessBand),
      paint: { ...accessBand.paint, 'line-width': widthCurve(roadWidth.service) },
    };
    return [band('', roadBands.local.zoom, localRoad), styledAccess];
  }
  if (otherRoadLayer.test(id)) {
    if (id === 'roads_bridges_other_casing') {
      return [{
        ...layer,
        minzoom: roadBands.access.zoom,
        filter: ['all', filter, accessRoad],
        layout: { ...layer.layout, 'line-join': 'round', 'line-cap': 'butt' },
        paint: {
          ...layer.paint,
          'line-color': stepToClose(palette.bridges_other_casing, palette.streetCloseBridgeCasing),
          'line-gap-width': widthCurve(roadWidth.service),
        },
      } as LayerSpecification];
    }
    if (id === 'roads_bridges_other' && layer.type === 'line') {
      const paint = { ...layer.paint };
      delete paint['line-dasharray'];
      const access = squareEnds(band('', roadBands.access.zoom, accessRoad) as LineLayerSpecification);
      return [{
        ...access,
        layout: { ...access.layout, 'line-join': 'round', 'line-cap': 'butt' },
        paint: { ...paint, 'line-width': widthCurve(roadWidth.service), 'line-color': stepToClose(palette.other, palette.streetClose) },
      }];
    }
    if (id.startsWith('roads_tunnels_other')) {
      return [
        band('', roadBands.access.zoom, accessRoad),
        closeTrails(band('_path', roadBands.trail.zoom, trail)),
        townWalkway(band('_walkway', roadBands.walkway.zoom, ['all', walkway, notTunnel, ['!=', 'kind_detail', 'corridor']]), palette),
      ];
    }
    return [
      id === 'roads_other' ? squareEnds(band('', roadBands.access.zoom, accessRoad)) : band('', roadBands.access.zoom, accessRoad),
      closeTrails(band('_path', roadBands.trail.zoom, id === 'roads_other' ? ['all', trail, ['!=', 'kind_detail', 'cycleway']] : trail)),
      townWalkway(band('_walkway', roadBands.walkway.zoom, ['all', walkway, notTunnel, ['!=', 'kind_detail', 'corridor']]), palette),
      band('_sidewalk', roadBands.sidewalk.zoom, sidewalk),
    ];
  }
  return [layer];
}

const symbolPriority: Record<string, number> = {
  places_country: labelPriority.country,
  places_region: labelPriority.region,
  places_locality: labelPriority.locality,
  roads_shields: labelPriority.highway,
  // So far out, a shield gives way to every name, an island's or a lake's too.
  roads_shields_province: labelPriority.water + 0.5,
  roads_labels_major_highway: labelPriority.highway,
  places_subplace: labelPriority.neighbourhood,
  roads_labels_major: labelPriority.arterial,
  pois: labelPriority.landmark,
  roads_labels_minor: labelPriority.localStreet,
  roads_labels_minor_trail: labelPriority.trail,
  roads_labels_minor_trail_close: labelPriority.trail,
  roads_labels_minor_access: labelPriority.access,
  address_label: labelPriority.address,
  arrows_clear_junctions: labelPriority.arrowClear,
  arrows_clear_crossings: labelPriority.crosswalkClear,
  arrows_clear_under: labelPriority.arrowClear,
  roads_oneway: labelPriority.arrow,
  roads_oneway_local: labelPriority.arrow,
  roads_oneway_access: labelPriority.arrow,
  roads_oneway_bridge: labelPriority.arrow,
  roads_oneway_local_bridge: labelPriority.arrow,
  roads_oneway_access_bridge: labelPriority.arrow,
  // The signs painted on parking spots are part of the ground, so everything else goes over them.
  [spotSignLayer]: labelPriority.arrow + 1,
  // A ferry route's name gives way to every other.
  ferry_labels: labelPriority.access,
  // Traffic lights are placed first, so street names and pins make room for them.
  traffic_signals: -1,
  // Restroom signs give way to street and place names, like other small places.
  restrooms: labelPriority.landmark,
  // Ground-level micro-details are placed last so they never displace labels or pins.
  micro_manholes: labelPriority.micro,
  micro_planters: labelPriority.micro,
  micro_fountains: labelPriority.micro,
  micro_bike_parking: labelPriority.micro,
  micro_speed_bumps: labelPriority.micro,
};

/**
 * What is placed otherwise close in, where the map has the streets' own tiles and holds names off the ground that
 * bridges hide: the bridges' names and arrows (5.4, 5.45), then those boxes (5.5), then the names of the ground's main
 * roads (5.6, 5.7). The numbers fall between `labelPriority.landmark` and `localStreet`, so places and pins come before
 * them all and the boxes never move one.
 */
const closePriority: Record<string, number> = {
  names_clear_under: 5.5,
  roads_oneway_bridge: 5.45,
  roads_oneway_local_bridge: 5.45,
  roads_oneway_access_bridge: 5.45,
  roads_labels_major_highway_bridge: labelPriority.highway,
  roads_labels_major_bridge: labelPriority.arterial,
  roads_labels_minor_bridge: 5.4,
  roads_labels_minor_access_bridge: 5.4,
  roads_labels_minor_trail_bridge: 5.4,
  roads_labels_minor_trail_close_bridge: 5.4,
  roads_shields_bridge: labelPriority.highway,
  roads_shields_close: 5.55,
  roads_labels_major_highway_close: 5.6,
  roads_labels_major_close: 5.7,
};

/** The one-way arrows of the streets on the ground, which keep their place under the bridges. */
const groundArrowLayers = new Set(['roads_oneway', 'roads_oneway_local', 'roads_oneway_access']);
/** Symbols that are paint on the ground: they keep their place in the stack instead of going on top with the labels. */
const isGroundPaint = (id: string) => groundArrowLayers.has(id) || id === 'street_cycle_marks';

const featureZoom: Record<string, number> = {
  roads_rail: mapDetail.rail,
  landuse_industrial: mapDetail.industrial,
  landuse_pedestrian: mapDetail.pedestrianArea,
  places_subplace: mapDetail.neighbourhood,
  water_waterway_label: mapDetail.riverName,
  address_label: mapDetail.address,
};

/**
 * Up to this zoom, primary roads draw in the highways' colours, only thinner. Intercity routes are often tagged trunk on some stretches and
 * primary on others, which otherwise breaks one highway into patches of two styles when zoomed out.
 */
export const overviewHighwayZoom = 9;

const trunkColors: Record<string, 'highway' | 'highway_casing_early' | 'highway_casing_late' | 'bridges_highway' | 'bridges_highway_casing'> = {
  roads_major: 'highway',
  roads_major_casing_early: 'highway_casing_early',
  roads_major_casing_late: 'highway_casing_late',
  roads_bridges_major: 'bridges_highway',
  roads_bridges_major_casing: 'bridges_highway_casing',
};

/** The zoomed-out highways built by wayline data sync, which fill in what the basemap leaves out. */
export const mainRoadsSource = 'main-roads';
/** The archive's highest zoom; the map scales it up from there. */
export const mainRoadsMaxZoom = 8;
/**
 * Below overviewHighwayZoom these main road layers draw from the main roads archive instead of the basemap, whose
 * zoomed-out tiles keep only motorways (trunk roads arrive at zoom 6 and primary roads at 7). Bridges and tunnels
 * draw as ordinary road there, as they are too short to see.
 */
const mainRoadLayers = new Set(['roads_major_casing_early', 'roads_major', 'roads_highway_casing_early', 'roads_highway']);
const replacedByMainRoads = /^roads_(?:(?:tunnels|bridges)_)?(?:major|highway)(?:_casing(?:_early)?)?$/;

// Major roads and highways draw their casing a second time above minor roads at overview zooms.
// From this zoom only the lower copy draws, so casings sit under every road fill and junctions merge into one shape.
const mergedCasingZoom = 12;

const widthCurve = (stops: WidthStops, at: (width: number, zoom: number) => ExpressionSpecification | number = (width) => width) =>
  ['interpolate', widthGrowth, ['zoom'], ...stops.flatMap(([zoom, width]) => [zoom, at(width, zoom)])] as ExpressionSpecification;
const isTrunk: ExpressionSpecification = ['==', ['get', 'kind_detail'], 'trunk'];
const isPrimary: ExpressionSpecification = ['==', ['get', 'kind_detail'], 'primary'];
/** A primary road with no route number, which the main roads archive names apart: through a city, one big street of many. */
const isPrimaryStreet: ExpressionSpecification = ['==', ['get', 'kind_detail'], 'primary_street'];
const isTertiary: ExpressionSpecification = ['==', ['get', 'kind_detail'], 'tertiary'];
const isTrunkOrPrimary: ExpressionSpecification = ['in', ['get', 'kind_detail'], ['literal', ['trunk', 'primary']]];
/**
 * The main roads drawn in the highway colours through a town: trunk roads, and primary roads that carry a route
 * number. Other main streets stay plain.
 */
const isNumberedRoute: ExpressionSpecification = ['any', isTrunk, ['all', isPrimary, ['has', 'ref']]];
/**
 * Trunk roads are tagged major_road but draw as wide as motorways, as they read as highways. Primary roads keep a
 * thin line at overview zooms. The other main roads have a width for their class. The curves share their stops.
 */
const majorStops = [...new Set([...roadWidth.major, ...roadWidth.primary, ...roadWidth.tertiary, ...roadWidth.trunk]
  .map(([zoom]) => zoom).filter((zoom) => zoom >= roadWidth.trunk[0][0]))].sort((a, b) => a - b);
/** Close in, a slip road or ramp is as wide as a side street, so no wide end sits on the narrower street it joins. */
const linkStops = 17;
function asLink(zoom: number, width: number | ExpressionSpecification): number | ExpressionSpecification {
  if (zoom < linkStops) return width;
  // One flat `case`, so the width for any other road stays its last value.
  const rest = Array.isArray(width) ? width.slice(1) : [width];
  return ['case', ['has', 'is_link'], widthAt(roadWidth.local, zoom), ...rest] as unknown as ExpressionSpecification;
}
const majorWidth = ['interpolate', widthGrowth, ['zoom'], ...majorStops.flatMap((zoom) => {
  const width = widthAt(roadWidth.major, zoom);
  const trunk = Math.max(width, widthAt(roadWidth.trunk, zoom));
  return [zoom, asLink(zoom, ['case', isTrunk, trunk,
    ['any', isPrimary, isPrimaryStreet], Math.max(width, widthAt(roadWidth.primary, zoom)),
    isTertiary, widthAt(roadWidth.tertiary, zoom), width])];
})] as ExpressionSpecification;
/**
 * Road edges at overview zooms. Motorways keep a crisp outline from zoom 5 while trunk and primary roads use lighter
 * edges so continental networks do not crowd borders and state/province labels, and trunk transitions stay smooth.
 */
const overviewCasing = {
  highway: ['interpolate', ['linear'], ['zoom'], 4, 0, 5, 0.45, 7, 0.65, overviewHighwayZoom, 0.75, 10, 1] as ExpressionSpecification,
  major: ['interpolate', ['linear'], ['zoom'], 4, 0, 5, ['case', isTrunk, 0.25, 0],
    7, ['case', isTrunk, 0.45, isPrimary, 0.25, 0], overviewHighwayZoom, ['case', isTrunk, 0.7, isPrimary, 0.4, 0],
    10, ['case', isTrunk, 0.8, isPrimary, 0.7, 1], 13, 1] as ExpressionSpecification,
};
const highwayWidth = ['interpolate', widthGrowth, ['zoom'],
  ...roadWidth.highway.flatMap(([zoom, width]) => [zoom, asLink(zoom, width)])] as ExpressionSpecification;
const roadWidths: [RegExp, ExpressionSpecification][] = [
  [/^roads_(?:(?:tunnels|bridges)_)?minor(?:_casing)?$/, widthCurve(roadWidth.local)],
  [/^roads_(?:(?:tunnels|bridges)_)?major(?:_casing(?:_early|_late)?)?$/, majorWidth],
  [/^roads_(?:(?:tunnels|bridges)_)?highway(?:_casing(?:_early|_late)?)?$/, highwayWidth],
  [/^roads_(?:(?:tunnels|bridges)_)?link(?:_casing)?$/, widthCurve(roadWidth.local)],
];
/** Ground-level road layers that turn one flat blue-grey close in, casings included, so they have no outline there. */
const closeStreets = /^roads_(?:minor|minor_service|major|highway|link|other)(?:_casing(?:_early|_late)?)?$/;
/** Bridge decks take the streets' own colour close in, with butt-capped ends. */
const closeBridgeFills = /^roads_bridges_(?:other|minor|minor_access|link|major|highway)$/;
/** Bridge casings stay visible at all zooms as a clear butt-capped edge along each side. */
const closeBridgeCasings = /^roads_bridges_(?:other|minor|link|major|highway)_casing$/;
/** Tunnel layers styled close in as subtle recessed underground passages in the same slate family. */
const closeTunnels = /^roads_tunnels_(?:minor|major|highway|link)(?:_casing)?$/;
function stepToClose(color: unknown, close: string): ExpressionSpecification {
  if (Array.isArray(color) && (color[0] === 'step' || color[0] === 'interpolate')) {
    return [...color, closeColorZooms[1], close] as ExpressionSpecification;
  }
  return ['step', ['zoom'], color, closeColorZooms[1], close] as ExpressionSpecification;
}
function toCloseColor(color: unknown, palette: ReturnType<typeof mapPalette>): ExpressionSpecification {
  // Paths keep their own colour: only the roads in the layer for other ways change.
  const close = Array.isArray(color) && color[0] === 'match' ? ['match', ['get', 'kind'], 'path', palette.footpath, palette.streetClose]
    : palette.streetClose;
  if (Array.isArray(color) && (color[0] === 'step' || color[0] === 'interpolate')) {
    return [...color, closeColorZooms[1], close] as ExpressionSpecification;
  }
  return ['step', ['zoom'], color, closeColorZooms[1], close] as ExpressionSpecification;
}
/** The basemap's lines of a bridge: its edges, shadows and deck. */
const givesWayToDecks = (id: string) => /^roads_bridges_\w+_(?:casing|shadow)$/.test(id) || closeBridgeFills.test(id);
/** Ambient elevation drop shadow drawn beneath bridge parapet casings and decks. */
function bridgeShadowLayer(casing: LineLayerSpecification, palette: ReturnType<typeof mapPalette>): LineLayerSpecification {
  return {
    id: casing.id.replace('_casing', '_shadow'),
    type: 'line',
    source: casing.source,
    'source-layer': casing['source-layer'],
    minzoom: Math.max(casing.minzoom ?? 0, 14),
    ...(casing.filter ? { filter: casing.filter } : {}),
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: {
      'line-color': palette.bridgeShadow,
      'line-gap-width': casing.paint?.['line-gap-width'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 14, 2, 16, 4, 17, 6, 18, 9, 20, 16],
      'line-blur': ['interpolate', ['linear'], ['zoom'], 14, 2, 16, 3.5, 17, 5.5, 18, 8, 20, 14],
    },
  };
}
/** White names with a slate glow on the close-in streets. Paths' names keep their colours. */
function closeLabel(layer: LayerSpecification, palette: ReturnType<typeof mapPalette>): LayerSpecification {
  if (layer.type !== 'symbol') return layer;
  const step = (far: unknown, near: string) => ['step', ['zoom'], far, closeColorZooms[1] - 0.5, near] as ExpressionSpecification;
  return { ...layer, paint: { ...layer.paint,
    'text-color': step(layer.paint?.['text-color'], palette.streetCloseLabel),
    'text-halo-color': step(layer.paint?.['text-halo-color'], palette.streetCloseLabelHalo) } };
}
/** Footpath widths, which stay thin at every zoom. */
const footpathWidth: WidthStops = [[14, 0.5], [17, 1.35], [20, 3]];
/**
 * On the web map a path is the same pale band at every zoom, and grows into the width it has close in. A trail stays
 * slimmer, but never so thin that it is lost in a park.
 */
const pathBandWidth: WidthStops = [[13.5, 1], [15, 1.5], [16, 2.9], [17, 5.75]];
const trailBandWidth: WidthStops = [[13.5, 1], [15, 1.2], [16, 1.8], [17, 5.75 * trailShare]];
// On the phones' map footpaths read as a thin green line, a little wider than the crossings that join them.
const pathWidth: WidthStops = [[14, 0.8], [17, 2], [20, 3.5]];
// Sidewalks are bands on the ground, doubling with each zoom, wide enough to reach the edge of the street beside them.
const localCasing = /^roads_minor_casing$/;
const localFill = /^roads_(?:bridges_)?minor(?:_access)?$/;
const mainFill = /^roads_(?:(?:tunnels|bridges)_)?major$/;
const mainCasing = /^roads_major_casing(?:_early|_late)?$/;
/** Cross ticks on railway track: their length, thickness and spacing in CSS pixels. */
const railTicks = { length: 8, thickness: 1.5, every: 27, zoom: 13.5 };
const raisedCasings = ['roads_major_casing_early', 'roads_highway_casing_early'];
const stackedRoad = /^roads_(?:bridges|tunnels)_/;

/** What footpaths are made of. Phones have no street tiles, so theirs is a line of its own from the street markings. */
function pathSurfaces(palette: ReturnType<typeof mapPalette>, web: boolean): LayerSpecification[] {
  if (web) return streetPathSurfaces(palette);
  return surfaceLayers({ id: 'path_surface', type: 'line', source: streetMarkingsSource, minzoom: streetTilesZoom,
    filter: ['all', ['==', ['get', 'marking'], 'path'], ['==', ['get', 'path'], 'footpath']] }, palette, 'footpath');
}

/**
 * `webPins` is false for the native apps, which draw the basemap's own sprite icons for places.
 * `lazyDetails` starts the traffic light, parking and street marking sources empty, for the web map to fill as the view
 * nears street level.
 */
/**
 * The language the map's labels are drawn in: the visitor's, where the basemap has names in it, else English. A
 * label falls back to the English name, then the name as mapped, and only English names are shortened.
 */
export const mapLanguage = mapLabelLanguage(language_script_pairs.map((pair) => pair.lang));

/**
 * Zoomed out, the map reads as a world map: countries in dark ordinary letters with their borders drawn firmly,
 * oceans named large and spaced out, and no city names until the continents fill the view.
 */
function worldLook(layer: LayerSpecification, palette: ReturnType<typeof mapPalette>) {
  const [near, far] = worldView.fade;
  const fade = <T>(world: T, town: T) => ['interpolate', ['linear'], ['zoom'], near, world, far, town] as ExpressionSpecification;
  if (layer.type === 'fill' && layer.id === 'water') layer.paint = { ...layer.paint, 'fill-color': fade(palette.world_water, palette.water) };
  if (layer.type === 'fill' && layer.id === 'earth') layer.paint = { ...layer.paint, 'fill-color': fade(palette.world_earth, palette.earth) };
  if (layer.type === 'line' && layer.id === 'boundaries_country') layer.paint = {
    'line-color': fade(palette.country_border, palette.boundaries), 'line-width': fade(1, 0.7),
    'line-dasharray': ['step', ['zoom'], ['literal', [1, 0]], far, ['literal', [2, 1]]],
  };
  if (layer.type === 'line' && layer.id === 'boundaries') layer.paint = {
    'line-color': fade(palette.region_border, palette.boundaries), 'line-width': fade(0.9, 0.75),
    'line-dasharray': [3, 2],
  };
  if (layer.type !== 'symbol' || !layer.layout) return;
  if (layer.id === 'places_country') {
    // One size for every country, wrapped tight, so as many as possible fit.
    Object.assign(layer.layout, { 'text-transform': 'none', 'text-max-width': 6, 'text-padding': 1,
      'text-size': ['interpolate', ['linear'], ['zoom'], 1, 12, 6, 16] });
    layer.paint = { ...layer.paint, 'text-color': palette.country_label, 'text-halo-color': palette.country_label_halo };
  }
  if (layer.id === 'places_locality') {
    layer.minzoom = worldView.cityNames;
  }
  if (layer.id === 'water_label_ocean') {
    const ocean = ['==', ['get', 'kind'], 'ocean'] as ExpressionSpecification;
    Object.assign(layer.layout, {
      'text-transform': ['step', ['zoom'], 'none', far, 'uppercase'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 1, ['case', ocean, 14, 11], far, ['case', ocean, 18, 11], 10, 12],
      'text-letter-spacing': ['step', ['zoom'], ['case', ocean, 0.25, 0.05], far, 0.1],
      'text-max-width': ['step', ['zoom'], ['case', ocean, 6, 9], far, 9],
    });
  }
}

/** Farther out than `worldView.roads` the map shows countries and their land, without a web of highways over it. */
function startRoadsPastWorldView(styled: LayerSpecification[]) {
  for (const layer of styled) {
    if (layer.type === 'line' && layer.id.startsWith('roads_')) layer.minzoom = Math.max(layer.minzoom ?? 0, worldView.roads);
  }
}

/** Turns a street's layer the close-in colour, edges bridges with a clear casing, and styles tunnels as recessed passages. */
function closeColor(layer: LayerSpecification, palette: ReturnType<typeof mapPalette>): void {
  if (layer.type !== 'line') return;
  if (closeStreets.test(layer.id)) {
    layer.paint = { ...layer.paint, 'line-color': toCloseColor(layer.paint?.['line-color'], palette) };
  } else if (closeBridgeFills.test(layer.id)) {
    layer.layout = { ...layer.layout, 'line-cap': 'butt', 'line-join': 'round' };
    layer.paint = { ...layer.paint, 'line-color': stepToClose(layer.paint?.['line-color'], palette.streetClose) };
  } else if (closeBridgeCasings.test(layer.id)) {
    layer.layout = { ...layer.layout, 'line-cap': 'butt', 'line-join': 'round' };
    layer.paint = {
      ...layer.paint,
      'line-color': stepToClose(layer.paint?.['line-color'], palette.streetCloseBridgeCasing),
      'line-opacity': 1,
      'line-width': bridgeEdgeWidth,
    };
  } else if (closeTunnels.test(layer.id)) {
    const isCasing = layer.id.endsWith('_casing');
    const color = layer.paint?.['line-color'];
    const target = isCasing ? palette.streetCloseTunnelCasing : palette.streetCloseTunnel;
    const lineColor = Array.isArray(color) && (color[0] === 'step' || color[0] === 'interpolate')
      ? [...color, closeColorZooms[1], target]
      : ['step', ['zoom'], color, closeColorZooms[1], target];
    layer.layout = { ...layer.layout, 'line-cap': 'butt' };
    layer.paint = {
      ...layer.paint,
      'line-color': lineColor as ExpressionSpecification,
      ...(isCasing ? { 'line-dasharray': [2.5, 2], 'line-opacity': 1 } : {}),
    };
  }
}

/** Crossings from the basemap, as a thin line: the native apps' cells of street markings paint their zebras over it. */
function surfaceCrossing(plain: { color: string; width: ExpressionSpecification }): LayerSpecification {
  return {
    id: 'roads_crossings', type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom: roadBands.sidewalk.zoom,
    filter: ['all', ['!has', 'is_tunnel'], ['!has', 'is_bridge'], ['==', 'kind', 'path'], ['==', 'kind_detail', 'crossing']],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': plain.color, 'line-width': plain.width },
  } as LayerSpecification;
}

/**
 * Paths of every kind before the streets' own tiles have them, on the ground or on bridges: the pale band they are
 * close in, with a thin edge as soon as there is room. A bike path looks like any other here: its green line comes with
 * the streets' own tiles, and the Biking layer marks bike paths from further out.
 */
function farPathLayers(id: string, palette: ReturnType<typeof mapPalette>, place: 'ground' | 'bridge'): LayerSpecification[] {
  const kind: ExpressionSpecification = ['get', 'kind_detail'];
  const isTrail: ExpressionSpecification = ['in', kind, ['literal', ['bridleway', 'path']]];
  const named: ExpressionSpecification = ['all', ['has', 'name'], ['!=', ['get', 'name'], '']];
  const here: ExpressionSpecification = place === 'bridge' ? ['has', 'is_bridge'] : ['all', ['!', ['has', 'is_bridge']], ['!', ['has', 'is_tunnel']]];
  const path: ExpressionSpecification = ['all', here, ['==', ['get', 'kind'], 'path'],
    ['!', ['in', kind, ['literal', [...hiddenTrailKinds, 'corridor']]]]];
  // Trails and paths with a name show from further out than the rest.
  const leads: ExpressionSpecification = ['any', isTrail, named];
  const shown: ExpressionSpecification = ['all', path, ['step', ['zoom'], leads, roadBands.walkway.zoom, true]];
  const stops = [...new Set([...pathBandWidth, ...trailBandWidth].map(([zoom]) => zoom))];
  const width = (more: number) => ['interpolate', widthGrowth, ['zoom'], ...stops.flatMap((zoom) => [zoom,
    ['case', isTrail, widthAt(trailBandWidth, zoom) + more, widthAt(pathBandWidth, zoom) + more]])] as ExpressionSpecification;
  const base = { type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom: roadBands.trail.zoom, maxzoom: streetTilesZoom, filter: shown } as const;
  return [
    { ...base, id: `${id}_edge`, minzoom: roadBands.walkway.zoom, layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: { 'line-color': palette.sidewalkEdge, 'line-width': width(1.2) } },
    { ...base, id, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': palette.footpathBand, 'line-width': width(0) } },
  ];
}

/** Bike paths over the streets and sidewalks, under crosswalks and lane lines. */
function bikeLaneLayers(palette: ReturnType<typeof mapPalette>, closeTiles: boolean): LayerSpecification[] {
  if (closeTiles) return [...streetCyclePathLayers(palette), cycleLineLayer('street_cycle_line', palette, 'ground'), streetCycleSplitLayer('street_cycle_split', palette, 'split'), streetCycleMarkLayer()];
  return [{
    id: 'roads_other_cycleway', type: 'line', source: 'basemap', 'source-layer': 'roads',
    minzoom: roadBands.trail.zoom,
    filter: ['all', ['==', ['get', 'kind'], 'path'], ['==', ['get', 'kind_detail'], 'cycleway'], ['!', ['has', 'is_bridge']], ['!', ['has', 'is_tunnel']]],
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: {
      'line-color': palette.bikeLane,
      'line-width': widthCurve(bikeLaneWidth),
      'line-dasharray': [2, 1.8],
      'line-opacity': 0.78,
    },
  }];
}

/** The sidewalks and paths on bridges, where the map has the streets' own tiles. */
function closeBridgePathLayers(palette: ReturnType<typeof mapPalette>): LayerSpecification[] {
  // Those on a low bridge come with it.
  const kind: ExpressionSpecification = ['get', 'style'];
  const onDeck: ExpressionSpecification = ['all', ['has', 'style'], ['!', ['has', 'level']]];
  return [
    ...farPathLayers('far_bridge_paths', palette, 'bridge'),
    ...sidewalkLayers({ id: 'bridge_sidewalk', type: 'line', source: streetTilesSource, 'source-layer': 'walkway', minzoom: streetTilesZoom,
      filter: ['all', onDeck, ['==', kind, 'sidewalk'], ['!', ['has', 'rail']]] }, palette, 'bridge_sidewalk', { omitJoints: true, cap: 'butt' }),
    ...pathLayers('bridge_paths', 'walkway', palette, ['all', onDeck, ['any', ['!=', kind, 'sidewalk'], ['has', 'rail']]], bridgePathKinds),
    cycleLineLayer('bridge_cycle_line', palette, 'bridge'),
    streetCycleSplitLayer('bridge_cycle_split', palette, 'split_bridge'),
  ];
}

/** The sidewalks, footpaths, bike paths and trails on bridges. `closeTiles` says whether the map has the streets' own tiles. */
function bridgePathLayers(palette: ReturnType<typeof mapPalette>, closeTiles: boolean): LayerSpecification[] {
  if (closeTiles) return closeBridgePathLayers(palette);
  const onBridge: ExpressionSpecification = ['all', ['has', 'is_bridge'], ['==', ['get', 'kind'], 'path']];
  const isKind = (...kinds: string[]): ExpressionSpecification => ['in', ['get', 'kind_detail'], ['literal', kinds]];
  const bridgeBase = (id: string, minzoom: number, filter: ExpressionSpecification): LineLayerSpecification =>
    ({ id, type: 'line', source: 'basemap', 'source-layer': 'roads', minzoom, filter: ['all', onBridge, filter] });
  const bridgeWalkwayFar: LayerSpecification = {
    ...bridgeBase('bridge_walkway_far', roadBands.walkway.zoom, isKind('footway', 'pedestrian', 'steps')),
    maxzoom: streetTilesZoom,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': palette.walkway, 'line-width': widthCurve(pathWidth) },
  };
  const bridgeTrails: LayerSpecification = {
    ...bridgeBase('bridge_trails', roadBands.trail.zoom, isKind('bridleway', 'path')),
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': palette.footpath, 'line-width': widthCurve(pathWidth) },
  };
  const bridgeCycleway: LayerSpecification = {
    ...bridgeBase('bridge_cycleway', roadBands.trail.zoom, isKind('cycleway')),
    layout: { 'line-join': 'round', 'line-cap': 'butt' },
    paint: { 'line-color': palette.bikeLane, 'line-width': widthCurve(bikeLaneWidth), 'line-dasharray': [2, 1.8], 'line-opacity': 0.78 },
  };
  const bridgeSidewalk = sidewalkLayers(bridgeBase('bridge_sidewalk', streetTilesZoom, isKind('sidewalk')),
    palette, 'bridge_sidewalk', { omitJoints: true, cap: 'butt' });
  const bridgeFootpath = footpathLayers(
    bridgeBase('bridge_footpath', streetTilesZoom, isKind('footway', 'pedestrian', 'steps')),
    palette, 'bridge_footpath', {
      flatFilter: ['all', onBridge, isKind('footway', 'pedestrian')],
      stepsFilter: ['all', onBridge, isKind('steps')],
    },
  );
  return [bridgeWalkwayFar, bridgeTrails, ...bridgeSidewalk, ...bridgeFootpath, bridgeCycleway];
}

/**
 * Paved squares are filled over the zoomed-out paths, which lead across them only to route: those
 * paths come from the basemap, which a style cannot cut where it crosses a square.
 */
function pavedOverFarPaths(layers: LayerSpecification[], farPaths: boolean) {
  // A style without the far paths is left as it is.
  if (!farPaths) return;
  const [squares] = layers.splice(layers.findIndex((layer) => layer.id === 'landuse_pedestrian'), 1);
  layers.splice(layers.findIndex((layer) => layer.id === 'far_paths') + 1, 0, squares);
}

/**
 * Close in, the names of paths are written along the streets' own tiles, which leave out the stretches that a
 * paved square hides.
 */
function namesOffSquares(layers: LayerSpecification[], closeTiles: boolean) {
  if (!closeTiles) return;
  const at = layers.findIndex((layer) => layer.id === 'roads_labels_minor_trail');
  const far = layers[at] as SymbolLayerSpecification;
  layers.splice(at, 1, { ...far, maxzoom: streetTilesZoom },
    { ...far, id: `${far.id}_close`, source: streetTilesSource, 'source-layer': 'path_name', minzoom: streetTilesZoom });
}

/** Beside the streets' own ground, a street below it is only faint: at full strength it looks like a block on an island. */
function faintBelowGround(layer: LayerSpecification, closeTiles: boolean) {
  if (!closeTiles) return;
  if (layer.type !== 'line' || !closeTunnels.test(layer.id)) return;
  layer.paint = { ...layer.paint, 'line-opacity': ['step', ['zoom'], 1, streetTilesZoom, faintTunnel] };
}

/**
 * Close in, where the map holds names off the ground that bridges hide, the names and route shields on the bridges are
 * layers of their own, placed before that. The ground's main roads and shields are placed after it close in, and as
 * before further out.
 */
function namesOnBridges(layers: LayerSpecification[], closeTiles: boolean) {
  if (!closeTiles) return;
  for (let at = layers.length - 1; at >= 0; at--) {
    const layer = layers[at] as SymbolLayerSpecification;
    if (!/^roads_(shields|labels_(major|major_highway|minor|minor_access|minor_trail|minor_trail_close))$/.test(layer.id)) continue;
    const filter = layer.filter as LegacyFilterSpecification;
    // The shields' filter is an expression and the names' are not, and MapLibre takes no mix of the two.
    const has = ['has', 'is_bridge'];
    const not = layer.id === 'roads_shields' ? ['!', has] : ['!has', 'is_bridge'];
    const ground = { ...layer, filter: ['all', filter, not] } as unknown as SymbolLayerSpecification;
    const main = /major|shields/.test(layer.id);
    layers.splice(at, 1,
      ...(main ? [{ ...ground, maxzoom: streetTilesZoom }, { ...ground, id: `${layer.id}_close`, minzoom: streetTilesZoom }] : [ground]),
      { ...layer, id: `${layer.id}_bridge`, filter: ['all', filter, has] } as unknown as SymbolLayerSpecification);
  }
}

/** The symbols but the ground's arrows, in stack order: MapLibre places them from the top of the style stack first. */
function inPlacementOrder(layers: LayerSpecification[], closeTiles: boolean): LayerSpecification[] {
  const priorities = closeTiles ? { ...symbolPriority, ...closePriority } : symbolPriority;
  const priority = (id: string) => priorities[id] ?? labelPriority.water;
  return layers.filter((layer) => layer.type === 'symbol' && !isGroundPaint(layer.id))
    .sort((a, b) => priority(b.id) - priority(a.id));
}

/** The layers when they are wanted, or none. */
function onlyIf(wanted: boolean, wantedLayers: LayerSpecification[]): LayerSpecification[] {
  return wanted ? wantedLayers : [];
}

/** Takes a layer out of the list, or nothing when the list lacks it. */
function takeLayer(styled: LayerSpecification[], id: string): LayerSpecification[] {
  const at = styled.findIndex((layer) => layer.id === id);
  return at >= 0 ? styled.splice(at, 1) : [];
}

/** Puts the basemap's lines for tracks under the gravel beds, which hide them where the tracks' tags are prepared.
 *  Trams have no bed, so theirs stay over the streets they run in. So do all of them further out, where there is no
 *  bed and the roads would cover them. */
function bedOverOldTracks(styled: LayerSpecification[]) {
  const tram: ExpressionSpecification = ['==', ['get', 'kind_detail'], 'tram'];
  for (const id of ['roads_rail', 'roads_rail_ticks']) {
    const at = styled.findIndex((layer) => layer.id === id);
    if (at < 0) continue;
    const layer = styled[at] as LineLayerSpecification;
    const only = (which: ExpressionSpecification) => ['all', layer.filter as ExpressionSpecification, which] as ExpressionSpecification;
    styled.splice(at, 1, { ...layer, id: id + '_tram', filter: only(['step', ['zoom'], true, streetTilesZoom, tram]) });
    styled.splice(styled.findIndex((other) => other.id === 'street_rail_bank'), 0, { ...layer, filter: only(['!', tram]) });
  }
}

export function mapStyle(theme: Theme, { webPins = true, lazyDetails = true, language = mapLanguage } = {}): StyleSpecification {
  const palette = mapPalette(theme);
  const basemapLayers = layers('basemap', palette, { lang: language });
  for (const layer of basemapLayers) {
    if (featureZoom[layer.id] !== undefined) layer.minzoom = featureZoom[layer.id];
    if (raisedCasings.includes(layer.id)) layer.maxzoom = mergedCasingZoom;
    if (layer.type === 'line' && layer.id === 'roads_highway_casing_early') layer.paint = { ...layer.paint, 'line-width': overviewCasing.highway };
    if (layer.type === 'line' && layer.id === 'roads_major_casing_early') layer.paint = { ...layer.paint, 'line-width': overviewCasing.major };
    if (layer.type === 'line' && layer.id.startsWith('roads_') && !layer.paint?.['line-dasharray']) {
      // Round joins keep bends smooth; ground-level roads switch to butt ends close in so no rounded cap pokes across
      // junctions or class transitions. Bridges and tunnels keep their own caps.
      layer.layout = { ...layer.layout, 'line-join': 'round', ...(stackedRoad.test(layer.id) ? {} : { 'line-cap': roadCap }) };
    }
    const width = layer.type === 'line' ? roadWidths.find(([pattern]) => pattern.test(layer.id))?.[1] : undefined;
    if (width && layer.type === 'line') {
      // Casings draw around the fill, so they take the fill width as their gap.
      layer.paint = { ...layer.paint, [layer.id.includes('_casing') ? 'line-gap-width' : 'line-width']: width };
    }
    if (localCasing.test(layer.id) && layer.type === 'line') {
      layer.paint = { ...layer.paint,
        'line-opacity': ['step', ['zoom'], 0, closeColorZooms[0], 1] };
    }
    if (mainCasing.test(layer.id) && layer.type === 'line') {
      // Through town only numbered routes keep an edge; zoomed out, the fine edges stay as they are.
      const edged: ExpressionSpecification = ['case', isNumberedRoute, 1, 0];
      layer.paint = { ...layer.paint, 'line-opacity': ['step', ['zoom'],
        1, overviewHighwayZoom, edged, closeColorZooms[0], 1] };
    }
    if (localFill.test(layer.id) && layer.type === 'line') {
      layer.paint = { ...layer.paint, 'line-color': ['step', ['zoom'],
        palette.minor_far, closeColorZooms[0], palette.minor_b] };
    }
    // Each track is its own pale hairline, so a rail yard reads as texture, not as a dark block.
    if (layer.id === 'roads_rail' && layer.type === 'line') {
      layer.filter = railFilter();
      layer.layout = { ...layer.layout, 'line-join': 'round', 'line-cap': 'round' };
      layer.paint = { 'line-color': palette.railway, 'line-width': 1 };
    }
    if (mainFill.test(layer.id) && layer.type === 'line') {
      // Where two main roads cross, the higher class lies on top, so pale main streets don't cut a numbered route into
      // dashes at every crossing.
      layer.layout = { ...layer.layout, 'line-sort-key': ['case', isTrunk, 3, isNumberedRoute, 2, ['any', isPrimary, isPrimaryStreet], 1, 0] };
    }
    if (layer.id === 'landuse_park' && layer.type === 'fill') {
      // Parks and forests fade in, and while they do, the soft edge of each shape would show as a seam wherever two meet.
      layer.paint = { ...layer.paint, 'fill-antialias': ['step', ['zoom'], false, 11, true] };
    }
    const trunkColor = trunkColors[layer.id];
    if (trunkColor && layer.type === 'line') {
      // Trunk roads are tagged major_road, but read as highways: draw them in the highway colours. Zoomed out, every
      // primary road joins them, since an intercity route often switches between trunk and primary along the way.
      // Through town numbered routes stay in them, and other main streets are a flat band until close in.
      const base = layer.paint?.['line-color'] as string;
      const route = palette[trunkColor];
      const casing = trunkColor.includes('casing');
      const flat: ExpressionSpecification = ['case', isNumberedRoute, route, casing ? base : palette.arterial];
      layer.paint = { ...layer.paint, 'line-color': ['step', ['zoom'],
        ['case', isTrunkOrPrimary, route, isPrimaryStreet, palette.arterial, base], overviewHighwayZoom, flat,
        closeColorZooms[0], ['case', isNumberedRoute, route, base]] };
    }
    if (layer.id === 'landuse_school' && layer.type === 'fill') {
      layer.paint = {
        'fill-color': ['match', ['get', 'kind'], campusKinds, palette.campus, palette.school],
        'fill-outline-color': ['match', ['get', 'kind'], campusKinds, palette.campusEdge, palette.school],
        // Close in, school and campus grounds are plain land, as on Google Maps.
        'fill-opacity': ['step', ['zoom'], 1, closeColorZooms[1], 0],
      };
    }
    if (layer.id === 'buildings' && layer.type === 'fill') {
      layer.minzoom = mapDetail.building;
      layer.paint = {
        'fill-color': palette.buildings,
        'fill-outline-color': palette.buildingEdge,
        // Solid immediately where Google Maps first shows buildings, with no faded ghost transition.
        'fill-opacity': 1,
      };
    }
    if (layer.id === 'roads_other' && layer.type === 'line') {
      // Other access roads share the service road width; paths stay thin.
      const stops = [...new Set([...pathWidth, ...roadWidth.service].map(([zoom]) => zoom))].sort((a, b) => a - b);
      layer.paint = {
        'line-color': ['match', ['get', 'kind'], 'path', palette.footpath, palette.other],
        'line-width': ['interpolate', widthGrowth, ['zoom'], ...stops.flatMap((zoom) => [zoom,
          ['match', ['get', 'kind'], 'path', widthAt(pathWidth, zoom), widthAt(roadWidth.service, zoom)]])],
      } as typeof layer.paint;
    }
    if (layer.type !== 'symbol' || !layer.layout?.['text-font']) continue;
    layer.layout['text-font'] = ['Noto Sans Regular'];
    if (layer.paint?.['text-halo-color'] !== undefined) {
      // A soft glow under every name, except on water, where names go without, as on Google Maps.
      const water = layer.id.startsWith('water_');
      layer.paint = { ...layer.paint, 'text-halo-width': water ? labelGlow.water : labelGlow.width,
        ...(water ? {} : { 'text-halo-blur': labelGlow.blur }) };
    }
    if (layer.id === 'pois') stylePoiLayer(layer, palette, webPins);
    if (layer.id === 'roads_shields') styleShieldLayer(layer);
    if (layer.id === 'roads_labels_minor' || layer.id === 'roads_labels_major') {
      layer.layout['text-field'] = withShortStreetNames(layer.layout['text-field'], language) as ExpressionSpecification;
    }
    if (layer.id === 'roads_labels_minor') {
      layer.layout['text-field'] = ['case', ['any', stationDrive, streetBikeway], ['format', ''], layer.layout['text-field']] as ExpressionSpecification;
      layer.minzoom = roadBands.local.labelZoom;
      layer.layout['text-size'] = 12;
      layer.layout['symbol-spacing'] = 325;
    }
    if (layer.id === 'roads_labels_major') layer.layout['symbol-spacing'] = [
      'interpolate', ['linear'], ['zoom'], 11, roadLabelSpacing.major.overview, 14, roadLabelSpacing.major.detail,
    ];
    stylePlaceLayer(layer, theme, palette, neighbourhoodFilter);
  }
  basemapLayers.forEach((layer) => closeColor(layer, palette));
  basemapLayers.forEach((layer) => worldLook(layer, palette));
  const ferries: LayerSpecification = {
    id: 'ferry_lines', type: 'line', source: 'basemap', 'source-layer': 'roads', filter: ['==', ['get', 'kind'], 'ferry'],
    // Dashes 10 px long and 3.5 px apart; the basemap gives them in line widths.
    paint: { 'line-color': palette.ferry, 'line-width': 1.25, 'line-dasharray': [8, 2.8] },
  };
  const ferryNames: LayerSpecification = {
    id: 'ferry_labels', type: 'symbol', source: 'basemap', 'source-layer': 'roads', minzoom: 13,
    filter: ['all', ['==', ['get', 'kind'], 'ferry'], ['has', 'name']],
    layout: {
      'symbol-placement': 'line', 'symbol-spacing': 325, 'text-size': 11, 'text-font': ['Noto Sans Regular'],
      'text-field': ['coalesce', ['get', `name:${language}`], ['get', 'name']],
    },
    paint: {
      'text-color': palette.ocean_label, 'text-halo-color': palette.water,
      'text-halo-width': labelGlow.width, 'text-halo-blur': labelGlow.blur,
    },
  };
  // Crosswalks draw over the road they cross, with the lane lines and turn arrows, above every road at ground level.
  // The footpath layers under the roads only show their ends.
  const crossing = { color: palette.crossing, width: widthCurve(footpathWidth) };
  // A row of planters mapped across a bike lane has its gap for bikes there, so the lane goes over it.
  const micro = microDetailGroundLayers(theme, lazyDetails);
  const planterRows = micro.filter(({ id }) => id.startsWith('micro_planters_line'));
  const surfaceMarkings = [
    ...(lazyDetails ? [...streetGroundLayers(palette, lotLayers(theme)), ...streetRailLayers(palette)] : []),
    ...microBumpLayers(theme, lazyDetails),
    ...planterRows,
    ...bikeLaneLayers(palette, lazyDetails),
    ...(lazyDetails ? [] : [surfaceCrossing(crossing)]),
    ...streetMarkingLayers(theme, crossing, lazyDetails),
    ...micro.filter((layer) => !planterRows.includes(layer)),
    ...(lazyDetails ? streetRailBridgeLayers(palette) : []),
  ];
  const styled = basemapLayers.flatMap((layer): LayerSpecification[] => {
    const styledLayers = styleLayer(layer);
    return layer.id === 'roads_highway' ? [...styledLayers, ...surfaceMarkings] : styledLayers;
  }).concat(trafficSignalLayer(), restroomLayer(webPins), ...microDetailSymbolLayers(theme, lazyDetails), ferryNames);
  // The web map draws its own one-way arrows, as the basemap's pale ones are lost on a parking lot. The native apps
  // keep those.
  for (const layer of webPins ? styled : []) {
    if (layer.type === 'symbol' && layer.id.startsWith('roads_oneway')) {
      layer.layout = { ...layer.layout, 'icon-image': onewayArrowImage };
    }
  }
  // Sidewalks and footpaths lie under the buildings as well as the roads, so neither is ever covered by them.
  const sidewalkIndex = styled.findIndex((layer) => layer.id === 'roads_other_sidewalk');
  const [sidewalkLine] = styled.splice(sidewalkIndex, 1);
  const mapped = sidewalkLine as LineLayerSpecification;
  // Pull green park trails below pedestrian fills so trails never poke into the middle of a footpath.
  const parkTrails = takeLayer(styled, 'roads_other_path');
  // The web map draws every kind of path in one place, so none has a look of its own.
  if (lazyDetails) takeLayer(styled, 'roads_other_walkway');
  // Streets whose sidewalks are only a tag have them as lines beside the road in the street markings.
  const tagged: LineLayerSpecification = { id: 'street_sidewalks', type: 'line', source: streetMarkingsSource,
    minzoom: roadBands.sidewalk.zoom, filter: ['==', ['get', 'marking'], 'sidewalk'] };
  const ground = (id: string, source: string, minzoom: number, ...filter: ExpressionSpecification[]): LineLayerSpecification =>
    ({ id, type: 'line', source, minzoom, filter: ['all', ...filter] });
  const basemapFootpaths = lazyDetails ? [] : footpathLayers({ ...mapped, filter: mappedFootpaths }, palette, 'footpath', {
    flatFilter: ['all', mappedFootpaths, ['!=', 'kind_detail', 'steps']] as unknown as ExpressionSpecification,
    stepsFilter: ['all', mappedFootpaths, ['==', 'kind_detail', 'steps']] as unknown as ExpressionSpecification,
  });
  const mappedSidewalks = lazyDetails ? [] : sidewalkLayers({ ...mapped,
    filter: ['all', mapped.filter as LegacyFilterSpecification, ['==', 'kind_detail', 'sidewalk']] }, palette);
  const taggedSidewalks = lazyDetails ? [] : sidewalkLayers(tagged, palette, tagged.id);
  const isEdge = (layer: LayerSpecification) => layer.id.endsWith('_edge');
  const pedestrianEdges = [...basemapFootpaths, ...mappedSidewalks, ...taggedSidewalks].filter(isEdge);
  const footpathFills = basemapFootpaths.filter((layer) => !isEdge(layer));
  const sidewalkFills = [...mappedSidewalks, ...taggedSidewalks].filter((layer) => !isEdge(layer));
  styled.splice(styled.findIndex((layer) => layer.id === 'buildings'), 0,
    // Track beds lie under every path on the ground, so none is painted over.
    ...(lazyDetails ? [...streetRailBedLayers(palette), ...farPathLayers('far_paths', palette, 'ground'), ...streetPathLayers(palette)] : parkTrails),
    ...pedestrianEdges,
    ...footpathFills,
    ...pathSurfaces(palette, lazyDetails),
    ...onlyIf(lazyDetails, squareLayers(theme)),
    // What a square has laid into it in something else.
    ...onlyIf(lazyDetails, surfaceLayers(ground('square_paths', streetTilesSource, streetTilesZoom, ['has', 'surface']), palette, 'footpath')
      .map((layer) => ({ ...layer, 'source-layer': 'square_path' }))),
    ...sidewalkFills,
    ...onlyIf(!lazyDetails, surfaceLayers({ ...tagged, id: 'street_sidewalks_surface', minzoom: streetTilesZoom }, palette)),
  );
  if (lazyDetails) bedOverOldTracks(styled);
  pavedOverFarPaths(styled, lazyDetails);
  namesOffSquares(styled, lazyDetails);
  namesOnBridges(styled, lazyDetails);
  // Keep service roads below all real streets by moving roads_link right before roads_minor.
  const linkIndex = styled.findIndex((layer) => layer.id === 'roads_link');
  const minorIndex = styled.findIndex((layer) => layer.id === 'roads_minor');
  if (linkIndex >= 0 && minorIndex > linkIndex) {
    const [linkLayer] = styled.splice(linkIndex, 1);
    styled.splice(styled.findIndex((layer) => layer.id === 'roads_minor'), 0, linkLayer);
  }
  // Replace raw dashed blue-grey bridge path layers with clean Wayline bridge sidewalks, footpaths, cycleways, and trails.
  const bridgeHighwayAt = styled.findIndex((layer) => layer.id === 'roads_bridges_highway');
  if (bridgeHighwayAt >= 0) styled.splice(bridgeHighwayAt + 1, 0, ...bridgePathLayers(palette, lazyDetails));
  // Ambient elevation drop shadows sit beneath bridge parapet casings and decks so overpasses visibly float above
  // ground streets, crosswalks, and buildings. Highway bridge shadows sit above lower bridges.
  const bridgeCasingIds = ['roads_bridges_other_casing', 'roads_bridges_link_casing', 'roads_bridges_minor_casing', 'roads_bridges_major_casing'];
  const lowerBridgeShadows = bridgeCasingIds
    .map((id) => styled.find((layer): layer is LineLayerSpecification => layer.id === id && layer.type === 'line'))
    .filter((layer): layer is LineLayerSpecification => layer !== undefined)
    .map((casing) => bridgeShadowLayer(casing, palette));
  const firstBridgeAt = styled.findIndex((layer) => layer.id === 'roads_bridges_other_casing');
  if (firstBridgeAt >= 0 && lowerBridgeShadows.length) styled.splice(firstBridgeAt, 0, ...lowerBridgeShadows);
  const highwayBridgeCasingAt = styled.findIndex((layer) => layer.id === 'roads_bridges_highway_casing');
  if (highwayBridgeCasingAt >= 0) {
    const highwayBridgeCasing = styled[highwayBridgeCasingAt];
    if (highwayBridgeCasing.type === 'line') {
      const shadow = bridgeShadowLayer(highwayBridgeCasing, palette);
      styled.splice(highwayBridgeCasingAt, 0, shadow);
      if (lazyDetails) {
        const { 'line-gap-width': _, ...side } = shadow.paint!;
        styled.splice(styled.findIndex(({ id }) => id === 'roads_bridges_highway') + 1, 0, ...streetBridgeLayers(palette, side));
        // The basemap's bridges give way to the tiles' decks. Left under them, they stick out where a deck is narrower
        // than the line, or slants into the one beside it, as pale squares with no edge. MapLibre keeps showing the
        // tiles of the zoom before while new ones come.
        for (const layer of styled) if (givesWayToDecks(layer.id)) layer.maxzoom = streetTilesZoom;
      }
    }
  }
  // Buildings cover the streets and paths on the ground, so a road or a footpath that runs into or under one stops at
  // its wall. Bridges still cross above them.
  const isBuilding = ({ id }: LayerSpecification) => id === 'buildings' || id === 'building_parts';
  const buildings = styled.filter(isBuilding);
  const uncovered = styled.filter((layer) => !isBuilding(layer));
  const groundArrows = uncovered.filter(({ id }) => groundArrowLayers.has(id));
  for (const layer of groundArrows) takeLayer(uncovered, layer.id);
  uncovered.splice(uncovered.findIndex(({ id }) => id.startsWith('roads_bridges_')), 0,
    ...groundArrows, ...buildings, ...streetPassageLayers(palette, lazyDetails));
  // The bike symbols are paint on the ground too, so a bridge of any kind hides those under it.
  const marks = takeLayer(uncovered, 'street_cycle_marks');
  uncovered.splice(uncovered.findIndex(({ id }) => id === 'street_rail_bridge_edge'), 0, ...marks);
  styled.splice(0, styled.length, ...uncovered);
  styled.push(...arrowClearLayers(lazyDetails));
  // Routes run over the water and under every bridge, pier, road and name.
  styled.splice(styled.findIndex(({ id }) => id === 'water_river') + 1, 0, ferries);
  function styleLayer(layer: LayerSpecification): LayerSpecification[] {
    // Close in, a tunnel's service roads and paths are left out: their dashes and stubs only clutter its mouth.
    if (layer.id.startsWith('roads_tunnels_other')) layer.maxzoom = closeStreetTunnels;
    faintBelowGround(layer, lazyDetails);
    // Main-road bridges draw from the zoom main roads hand over to the basemap, like highway bridges, not from 12,
    // which left a gap in every highway at each river crossing in between.
    if (layer.id === 'roads_bridges_major') layer.minzoom = overviewHighwayZoom;
    if (mainRoadsArchive && layer.id === 'roads_shields' && layer.type === 'symbol') {
      return [provinceShieldLayer(layer, mainRoadsSource), layer];
    }
    if (mainRoadsArchive && replacedByMainRoads.test(layer.id) && layer.type === 'line') {
      const basemap = { ...layer, minzoom: Math.max(layer.minzoom ?? 0, overviewHighwayZoom) };
      if (!mainRoadLayers.has(layer.id)) return [basemap];
      const { minzoom: _, ...overview } = layer;
      return [{ ...overview, id: layer.id + '_overview', source: mainRoadsSource, maxzoom: overviewHighwayZoom }, basemap];
    }
    if (layer.id === 'roads_minor_service') {
      return [...roadLayers(layer, palette), parkingAisleLayer(theme, lazyDetails), ...onlyIf(lazyDetails, farLotLayers(theme))];
    }
    if (layer.id === 'roads_rail' && layer.type === 'line') return [layer, {
      ...layer, id: 'roads_rail_ticks', minzoom: railTicks.zoom,
      filter: ['all', layer.filter as ExpressionSpecification, ['!', ['has', 'is_tunnel']]],
      // Square ends, or each tick would grow into a blob.
      layout: { ...layer.layout, 'line-cap': 'butt' },
      // A wide line cut into very short dashes: the width is the tick's length, and dashes are in line widths.
      paint: { ...layer.paint, 'line-width': railTicks.length, 'line-dasharray':
        [railTicks.thickness / railTicks.length, (railTicks.every - railTicks.thickness) / railTicks.length] },
    }];
    if (layer.id === 'buildings' && layer.type === 'fill') return [
      ...onlyIf(!lazyDetails, parkingLayers(theme)),
      // An underground station or car park is mapped as a building too, and would cover the streets above it.
      { ...layer, filter: ['all', ['==', 'kind', 'building'], ['any', ['!has', 'layer'], ['>=', 'layer', 0]]] },
      { ...layer, id: 'building_parts', minzoom: mapDetail.buildingPart,
        filter: ['all', ['==', 'kind', 'building_part'], ['any', ['!has', 'layer'], ['>=', 'layer', 0]]] },
    ];
    return roadLayers(layer, palette);
  }
  // Under every road the basemap draws.
  if (sideStreetsArchive) styled.splice(styled.findIndex((layer) => 'source-layer' in layer && layer['source-layer'] === 'roads'), 0,
    sideStreetsLayer(palette.minor_far));
  startRoadsPastWorldView(styled);
  narrowUnderStreetTiles(styled, lazyDetails);
  return {
    version: 8,
    glyphs: asset('fonts/{fontstack}/{range}.pbf').replaceAll('%7B', '{').replaceAll('%7D', '}'),
    sprite: asset('sprites/' + theme),
    sources: {
      basemap: { type: 'vector', url: 'pmtiles://' + basemapArchive },
      ...(mainRoadsArchive ? { [mainRoadsSource]: { type: 'vector', url: 'pmtiles://' + mainRoadsArchive } as const } : {}),
      ...(sideStreetsArchive ? { [sideStreetsSource]: { type: 'vector', url: 'pmtiles://' + sideStreetsArchive } as const } : {}),
      [mapDetailsSource]: mapDetailsSourceSpec(lazyDetails ? { type: 'FeatureCollection', features: [] } : undefined),
      ...microDetailsSourceEntry(lazyDetails),
      ...(lazyDetails ? { [streetTilesSource]: streetTilesSpec() } : {}),
      [streetMarkingsSource]: streetMarkingsSourceSpec(lazyDetails ? { type: 'FeatureCollection', features: [] } : undefined),
    },
    layers: [
      ...styled.filter(layer => layer.type !== 'symbol' || isGroundPaint(layer.id)),
      ...inPlacementOrder(styled, lazyDetails),
    ],
  };
}
