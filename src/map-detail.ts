// Use MapLibre zoom levels throughout. Leaflet uses 256 px tiles.
export const leafletZoomOffset = 1;
export const mapDetail = {
  rail: 12,
  neighbourhood: 12,
  industrial: 13,
  pedestrianArea: 14.5,
  campusTitle: 14.5,
  indoor: 17,
  indoorNames: 17.75,
  placeCategory: 17,
  building: 14.5,
  buildingPart: 17,
  address: 18,
};

export const roadBands = {
  local: { zoom: 12, labelZoom: 14, arrowZoom: 17 },
  trail: { zoom: 13.5, labelZoom: 15, arrowZoom: 19 },
  walkway: { zoom: 15, labelZoom: Infinity, arrowZoom: Infinity },
  sidewalk: { zoom: 16, labelZoom: Infinity, arrowZoom: Infinity },
  access: { zoom: 15.75, labelZoom: 16.5, arrowZoom: 19 },
};

export const roadLabelSpacing = {
  major: { overview: 325, detail: 240 },
  shield: { overview: 600, detail: 420 },
};

export const sidewalkKinds = ['sidewalk', 'crossing'];
export const trailKinds = ['cycleway', 'bridleway', 'path'];
export const hiddenTrailKinds = [...sidewalkKinds, 'corridor', 'pier'];
export const mainRoadKinds = ['highway', 'major_road'];

export function localRoadBand(kind: unknown, detail: unknown, name?: unknown) {
  if (kind === 'other' || (kind === 'minor_road' && detail === 'service')) return roadBands.access;
  if (kind === 'minor_road') return roadBands.local;
  if (kind !== 'path' || detail === 'corridor' || detail === 'pier') return;
  if (sidewalkKinds.includes(String(detail))) return roadBands.sidewalk;
  if (trailKinds.includes(String(detail)) || (detail !== 'steps' && typeof name === 'string' && name)) return roadBands.trail;
  return roadBands.walkway;
}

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
