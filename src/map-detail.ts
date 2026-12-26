// Use MapLibre zoom levels throughout.
export const mapDetail = {
  rail: 12,
  neighbourhood: 12,
  industrial: 13,
  pedestrianArea: 14.5,
  campusTitle: 14.5,
  indoor: 17,
  indoorNames: 17.75,
  placeCategory: 17,
  // Buildings fade in from here and are fully drawn at zoom 16, where Google Maps (its zoom 17) first shows them.
  building: 15.5,
  buildingPart: 17,
  address: 18,
};

export const roadBands = {
  local: { zoom: 12, labelZoom: 13.5, arrowZoom: 17 },
  trail: { zoom: 13.5, labelZoom: 15, arrowZoom: 19 },
  walkway: { zoom: 15, labelZoom: Infinity, arrowZoom: Infinity },
  sidewalk: { zoom: 16, labelZoom: Infinity, arrowZoom: Infinity },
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
 * stay a step wider at every zoom so the hierarchy holds. From zoom 17 widths double with each zoom, as the ground
 * does, so a road keeps its true size up close and a divided road's two sides meet in one shape at junctions, as on
 * Google Maps.
 */
export const roadWidth = {
  local: [[12, 0.4], [13, 0.8], [14, 1.7], [15, 3.5], [16, 6], [17, 11], [18, 21], [20, 84]],
  // Main streets step down by class at city zoom, so a through street reads apart from a smaller one, and meet again
  // close in. `major` is a secondary road, and any main road of no other class here.
  major: [[6, 0], [12, 1.8], [14, 3.6], [15, 5.4], [16, 8.5], [17, 15], [18, 29], [20, 116]],
  tertiary: [[6, 0], [12, 1.2], [14, 2.6], [15, 4.2], [16, 7.5], [17, 15], [18, 29], [20, 116]],
  // Primary roads link towns across a province, so they show as thin lines from the overview, where the basemap first
  // carries them (zoom 7), instead of fading in with secondary roads.
  primary: [[6, 0], [7, 0.6], [9, 1], [12, 2.4], [14, 4.4], [15, 6.4], [16, 9], [17, 15], [18, 29], [20, 116]],
  // Motorways and trunk roads keep a clear width when zoomed out, so a highway reads as one unbroken line.
  highway: [[3, 0.4], [5, 0.9], [7, 1.4], [9, 1.7], [12, 2], [14, 4], [15, 6], [16, 9.5], [17, 17], [18, 32], [20, 128]],
  // Service roads, driveways and parking aisles share one width, as on Google Maps, where they all draw alike.
  service: [[15.5, 2.5], [16, 3.5], [17, 6.5], [18, 13], [20, 52]],
} satisfies Record<string, WidthStops>;

/** The same exponential (base 1.6) curve MapLibre draws between `stops`. */
export function widthAt(stops: WidthStops, zoom: number) {
  if (zoom <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z1, w1] = stops[i];
    if (zoom > z1) continue;
    const [z0, w0] = stops[i - 1];
    const t = (1.6 ** (zoom - z0) - 1) / (1.6 ** (z1 - z0) - 1);
    return w0 + (w1 - w0) * t;
  }
  return stops[stops.length - 1][1];
}

/** Local streets are flat until here, and their edge fades in over the next zoom, as on Google Maps. */
export const localEdgeFade = [15.5, 16.5] as const;
/** Main streets are one flat pale band until here, and turn white with an edge over the next zoom. */
export const mainEdgeFade = localEdgeFade;

export const sidewalkKinds = ['sidewalk', 'crossing'];
export const trailKinds = ['cycleway', 'bridleway', 'path'];
export const hiddenTrailKinds = [...sidewalkKinds, 'corridor', 'pier'];
export const mainRoadKinds = ['highway', 'major_road'];

// Lower numbers get first choice of space for labels.
export const labelPriority = {
  locality: 0,
  highway: 1,
  neighbourhood: 2,
  arterial: 3,
  water: 4,
  landmark: 5,
  localStreet: 6,
  trail: 7,
  access: 8,
  address: 9,
  arrow: 10,
};

/**
 * The world view's look: its colours hold to the first zoom of `fade` and are the town colours by the second, and
 * city names wait for `cityNames`, so the widest views name only countries and seas.
 */
export const worldView = { fade: [4, 6], cityNames: 3 } as const;
