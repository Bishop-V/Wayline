import type { ExpressionSpecification } from 'maplibre-gl';

// Use MapLibre zoom levels throughout.
export const mapDetail = {
  rail: 12,
  neighbourhood: 11,
  riverName: 11,
  industrial: 13,
  pedestrianArea: 14.5,
  campusTitle: 14.5,
  indoor: 17,
  indoorNames: 17.75,
  placeCategory: 17,
  // Buildings appear crisp and solid at zoom 16, where Google Maps (its zoom 17) first shows them.
  building: 16,
  buildingPart: 17,
  address: 18,
};

export const roadBands = {
  local: { zoom: 12, labelZoom: 13.5, arrowZoom: 17 },
  trail: { zoom: 13.5, labelZoom: 15, arrowZoom: 19 },
  walkway: { zoom: 15, labelZoom: Infinity, arrowZoom: Infinity },
  sidewalk: { zoom: 17, labelZoom: Infinity, arrowZoom: Infinity },
  access: { zoom: 15.75, labelZoom: 16.5, arrowZoom: 19 },
};

export const roadLabelSpacing = {
  major: { overview: 325, detail: 240 },
  shield: { overview: 600, detail: 420 },
};

export type WidthStops = readonly (readonly [zoom: number, width: number])[];

/**
 * Road fill widths in CSS pixels at MapLibre zooms. Casings add about a pixel on each side; local streets have none
 * until close in (`localEdgeFade`).
 * Local streets are wide enough to read as lines from the overview, as on Google Maps; main roads and motorways
 * stay a step wider at every zoom so the hierarchy holds. From zoom 17 widths are close to the real roadbed (about
 * 7 m for a local street and 12 m for a main one at mid latitudes) and double with each zoom, as the ground does, so
 * streets fill the space between their sidewalks and a divided road's two sides meet in one shape at junctions.
 */
export const roadWidth = {
  local: [[12, 0.4], [13, 0.8], [14, 1.7], [15, 3.5], [16, 8], [17, 18], [18, 36], [20, 144]],
  // Main streets step down by class at city zoom, so a through street reads apart from a smaller one, and meet again
  // close in. `major` is a secondary road, and any main road of no other class here.
  major: [[6, 0], [12, 1.8], [14, 3.6], [15, 5.4], [16, 13], [17, 30], [18, 60], [20, 240]],
  tertiary: [[6, 0], [12, 1.2], [14, 2.6], [15, 4.2], [16, 12], [17, 30], [18, 60], [20, 240]],
  // Primary roads link towns across a province, so they show as thin lines from the overview, where the basemap first
  // carries them (zoom 7), instead of fading in with secondary roads.
  primary: [[6, 0], [7, 0.6], [9, 1], [12, 1.9], [14, 3.8], [15, 5.7], [16, 13.5], [17, 30], [18, 60], [20, 240]],
  // Motorways and trunk roads keep a clear width when zoomed out, so a highway reads as one unbroken line.
  highway: [[3, 0.4], [5, 0.9], [7, 1.4], [9, 1.7], [12, 2], [14, 4], [15, 6], [16, 14], [17, 31], [18, 62], [20, 248]],
  // Service roads, driveways and parking aisles share one width, as on Google Maps, where they all draw alike.
  service: [[15.5, 2.5], [16, 5], [17, 12], [18, 24], [20, 96]],
} satisfies Record<string, WidthStops>;

/** Sidewalk bands, about 2.7 m wide on the ground from zoom 17 (tucked slightly under the curb). */
export const sidewalkWidth: WidthStops = [[17, 7], [18, 14], [20, 56]];
/** Footpath bands, slightly slimmer than sidewalks for crisp hierarchy. */
export const footpathWidthBand: WidthStops = [[17, 5.75], [18, 11.5], [20, 46]];
/** Dedicated bike lanes shown cleanly on the default map. */
export const bikeLaneWidth: WidthStops = [[13.5, 1], [15, 1.3], [16, 1.8], [17, 2.2], [18, 3], [20, 6]];
/** On-street bike lane bands, about 1.4 m wide on the ground from zoom 17. */
export const onStreetBikeLaneWidth: WidthStops = [[17, 3.5], [18, 7], [20, 28]];

/**
 * How fast widths grow between two stops: the ground doubles in size with each zoom, so a street that doubles from one
 * stop to the next keeps to its place on the ground all the way.
 */
export const widthGrowth: ['exponential', number] = ['exponential', 2];

/** The curve MapLibre draws between `stops`. */
export function widthAt(stops: WidthStops, zoom: number) {
  if (zoom <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z1, w1] = stops[i];
    if (zoom > z1) continue;
    const [z0, w0] = stops[i - 1];
    const t = (2 ** (zoom - z0) - 1) / (2 ** (z1 - z0) - 1);
    return w0 + (w1 - w0) * t;
  }
  return stops[stops.length - 1][1];
}

/** Local streets are flat until here, and their edge fades in over the next zoom, as on Google Maps. */
export const localEdgeFade = [15.5, 16.5] as const;
/** Main streets are one flat pale band until here, and turn white with an edge over the next zoom. */
export const mainEdgeFade = localEdgeFade;

/** Close in, every street (including highways) turns one flat blue-grey with no outline by zoom 17, where crossings appear. */
export const closeColorZooms = [16.0, 17.0] as const;
/** Ground-level roads end flush close in rather than poking rounded caps into cross streets or class transitions. */
export const roadCap: ExpressionSpecification = ['step', ['zoom'], 'round', closeColorZooms[0], 'butt'];
/**
 * Lanes and driveways end square close in, so one that stops at a wall or a ramp has no bulb on its end. The square
 * reaches half the lane's width past the end, which fills corners where two lanes meet and the gap at a slanted wall.
 */
export const laneCap: ExpressionSpecification = ['step', ['zoom'], 'round', closeColorZooms[0], 'square'];

export const sidewalkKinds = ['sidewalk', 'crossing'];
export const trailKinds = ['cycleway', 'bridleway', 'path'];
export const hiddenTrailKinds = [...sidewalkKinds, 'corridor', 'pier'];
export const mainRoadKinds = ['highway', 'major_road'];

// Lower numbers get first choice of space for labels.
export const labelPriority = {
  locality: 0,
  highway: 1,
  neighbourhood: 2,
  // Invisible boxes over painted crosswalks, placed before street names and arrows so neither lands on the bars.
  crosswalkClear: 2.5,
  arterial: 3,
  water: 4,
  landmark: 5,
  // Close in: the names and arrows on bridges, then invisible boxes over the ground that bridges hide, then the names
  // of the ground's roads and paths. Places and pins come before them all, so the boxes never move one.
  bridgeName: 5.4,
  bridgeArrow: 5.45,
  nameClear: 5.5,
  groundHighway: 5.6,
  groundArterial: 5.7,
  localStreet: 6,
  trail: 7,
  access: 8,
  address: 9,
  // Invisible boxes over junctions and covered lanes, placed just before the arrows so no arrow lands there.
  arrowClear: 9.5,
  arrow: 10,
  // Ground-level micro-details placed last so they never displace street names, pins or arrows.
  micro: 11,
};

/**
 * The world view's look: its colours hold to the first zoom of `fade` and are the town colours by the second, and
 * city names wait for `cityNames` and roads for `roads`, so the widest views show countries and seas.
 */
export const worldView = { fade: [4, 6], cityNames: 3, roads: 4 } as const;

/** Disables Zoom in / Zoom out when the map is already at its highest or lowest zoom, as on Google Maps. */
export function zoomButtonState(zoom: number, bounds: { min: number; max: number }) {
  const epsilon = 1e-3;
  return {
    canZoomIn: zoom < bounds.max - epsilon,
    canZoomOut: zoom > bounds.min + epsilon,
  };
}

/** Updates Zoom in / Zoom out buttons from the map's current zoom and limits. */
export function syncZoomButtons(
  map: { browseViewport(): { zoom: number }; zoomBounds?(): { min: number; max: number } } | undefined,
  zoomIn: { disabled: boolean },
  zoomOut: { disabled: boolean },
) {
  const bounds = map?.zoomBounds?.();
  if (!map || !bounds) return;
  const { canZoomIn, canZoomOut } = zoomButtonState(map.browseViewport().zoom, bounds);
  zoomIn.disabled = !canZoomIn;
  zoomOut.disabled = !canZoomOut;
}

/** How wide the edge along each side of a bridge is. */
export const bridgeEdgeWidth: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 12, 0.7, 16, 1.2, 17, 1.6, 20, 2.8];
