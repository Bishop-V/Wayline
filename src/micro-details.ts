// Cute, simple, tag-driven micro-details close to street level: manhole covers, planters, fountains, bike parking and speed bumps.
// The server's `micro-details` stage builds them in 0.05° grid cells.
import type { Feature, Geometry, Position } from 'geojson';
import type { ExpressionSpecification, GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import type { Theme } from './map-palette';
import { asset } from './region';
import { cellLoader } from './map-cells';

export const microDetailsSource = 'micro-details';
export const microDetailsFile = 'micro-details.geojson';

export const microDetailZoom = {
  fountainArea: 16.5,
  planterArea: 17,
  bikeParkingArea: 17,
  fountain: 17,
  planter: 17.5,
  bikeParking: 17.5,
  speedBump: 17.5,
  manhole: 18.5,
};
/** The web map fetches micro-details once the view nears the first zoom that shows them. */
export const microDetailsFetchZoom = microDetailZoom.fountainArea;

export type ManholeKind = 'default' | 'sewer' | 'drain' | 'water' | 'gas' | 'power' | 'telecom' | 'heating';
export type ManholeShape = 'round' | 'square';
export type PlanterMaterial = 'stone' | 'wood' | 'terracotta' | 'metal';
export type PlanterPlant = 'shrub' | 'flowers' | 'tree';
export type PlanterShape = 'round' | 'box';
export type FountainVariant = 'classic-round' | 'classic-square' | 'tiered-round' | 'tiered-square' | 'splash' | 'drinking' | 'wall' | 'dry';
export type BikeStyle = 'stands' | 'wall_loops' | 'shed' | 'lockers' | 'building' | 'two_tier' | 'cargo';

export const manholeKinds: readonly ManholeKind[] = ['default', 'sewer', 'drain', 'water', 'gas', 'power', 'telecom', 'heating'];
export const manholeShapes: readonly ManholeShape[] = ['round', 'square'];
export const planterMaterials: readonly PlanterMaterial[] = ['stone', 'wood', 'terracotta', 'metal'];
export const planterPlants: readonly PlanterPlant[] = ['shrub', 'flowers', 'tree'];
export const planterShapes: readonly PlanterShape[] = ['round', 'box'];
export const fountainVariants: readonly FountainVariant[] = [
  'classic-round', 'classic-square', 'tiered-round', 'tiered-square', 'splash', 'drinking', 'wall', 'dry',
];
export const bikeStyles: readonly BikeStyle[] = ['stands', 'wall_loops', 'shed', 'lockers', 'building', 'two_tier', 'cargo'];
const coverableBikeStyles: readonly BikeStyle[] = ['stands', 'wall_loops', 'two_tier', 'cargo'];

export type MicroDetailProps = {
  micro: 'manhole' | 'planter' | 'fountain' | 'bicycle_parking' | 'speed_bump';
  kind?: ManholeKind;
  shape?: string;
  material?: PlanterMaterial;
  plant?: PlanterPlant;
  style?: string;
  lit?: boolean;
  covered?: boolean;
  size?: 'm' | 'l';
  bearing?: number;
};

// Drawn large and shown small, so they stay sharp at the size they are on the ground.
export const manholeSize = 48;
export const planterSize = 48;
export const fountainSize = 20;
export const bikeParkingSize = 20;
export const speedBumpSize = { width: 22, height: 14 };

export const manholeImageId = (kind: ManholeKind, shape: ManholeShape) => `wayline-micro-manhole-${kind}-${shape}`;
export const planterImageId = (material: PlanterMaterial, plant: PlanterPlant, shape: PlanterShape) =>
  `wayline-micro-planter-${material}-${plant}-${shape}`;
export const fountainImageId = (variant: FountainVariant, lit = false) =>
  `wayline-micro-fountain-${variant}${lit && variant !== 'dry' ? '-lit' : ''}`;
export const fountainSprayImageId = (lit = false) => `wayline-micro-fountain-spray${lit ? '-lit' : ''}`;
export const bikeParkingImageId = (style: BikeStyle, covered = false) =>
  `wayline-micro-bike-${style}${covered && coverableBikeStyles.includes(style) ? '-covered' : ''}`;
export const speedDipImageId = 'wayline-micro-bump-dip';

/** Small `0.05°` grid cells; each feature is in every cell it touches. */
export const microDetailsAround = cellLoader<MicroDetailProps>({
  directory: 'micro-details', regionalFile: microDetailsFile, maxCells: 16, firstPointCells: false,
});

export function microDetailsSourceSpec(data: GeoJSONSourceSpecification['data'] = asset(microDetailsFile)): GeoJSONSourceSpecification {
  return { type: 'geojson', data, buffer: 32, tolerance: 0.2 };
}

export function microDetailsSourceEntry(enabled: boolean): Record<string, GeoJSONSourceSpecification> {
  if (!enabled) return {};
  return { [microDetailsSource]: microDetailsSourceSpec({ type: 'FeatureCollection', features: [] }) };
}

const METRES_PER_DEGREE = 111_320;
const SHARP_COS = Math.cos((75 * Math.PI) / 180);
const CURVE_COS = Math.cos((5 * Math.PI) / 180);
const STRAIGHT_COS = Math.cos((2 * Math.PI) / 180);

type LocalPoint = [number, number];

function turnCosine(a: LocalPoint, b: LocalPoint, c: LocalPoint): number | undefined {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const vx = c[0] - b[0];
  const vy = c[1] - b[1];
  const lu = Math.hypot(ux, uy);
  const lv = Math.hypot(vx, vy);
  if (lu < 1e-6 || lv < 1e-6) return undefined;
  return Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)));
}

function projectLocal(pts: Position[]): { local: LocalPoint[]; lon0: number; lat0: number; scaleX: number } {
  const n = pts.length;
  let lon0 = 0;
  let lat0 = 0;
  for (const p of pts) {
    lon0 += p[0];
    lat0 += p[1];
  }
  lon0 /= n;
  lat0 /= n;
  const scaleX = METRES_PER_DEGREE * Math.cos((lat0 * Math.PI) / 180);
  const local = pts.map((p): LocalPoint => [(p[0] - lon0) * scaleX, (p[1] - lat0) * METRES_PER_DEGREE]);
  return { local, lon0, lat0, scaleX };
}

function unprojectLocal(local: LocalPoint[], lon0: number, lat0: number, scaleX: number): Position[] {
  return local.map(([x, y]) => [lon0 + x / scaleX, lat0 + y / METRES_PER_DEGREE]);
}

function lerpPoint(a: LocalPoint, b: LocalPoint, t: number): LocalPoint {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function hasCurve(local: LocalPoint[], closed: boolean): boolean {
  const k = local.length;
  const start = closed ? 0 : 1;
  const end = closed ? k : k - 1;
  for (let i = start; i < end; i++) {
    const c = turnCosine(local[(i - 1 + k) % k], local[i], local[(i + 1) % k]);
    if (c !== undefined && c > SHARP_COS && c < CURVE_COS) return true;
  }
  return false;
}

/** Clamped, corner-preserving Chaikin smoothing for manually-traced curved polygon rings. */
export function smoothCurvedRing(ring: Position[], passes = 2): Position[] {
  if (ring.length < 4) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) return ring;
  const pts = ring.slice(0, -1);
  if (pts.length < 6 || pts.length > 200 || passes <= 0) return ring;

  const { local, lon0, lat0, scaleX } = projectLocal(pts);
  if (!hasCurve(local, true)) return ring;

  let cur = local;
  for (let pass = 0; pass < passes; pass++) {
    const k = cur.length;
    const pinned = cur.map((_, i) => {
      const c = turnCosine(cur[(i - 1 + k) % k], cur[i], cur[(i + 1) % k]);
      return c === undefined || c <= SHARP_COS || c >= STRAIGHT_COS;
    });
    const lens = cur.map((p, i) => {
      const next = cur[(i + 1) % k];
      return Math.hypot(next[0] - p[0], next[1] - p[1]);
    });
    const nextRing: LocalPoint[] = [];
    for (let i = 0; i < k; i++) {
      const length = lens[i];
      if (length < 1e-6) continue;
      const prevLen = lens[(i - 1 + k) % k];
      const nextLen = lens[(i + 1) % k];
      const nextIdx = (i + 1) % k;
      let t0 = pinned[i] ? 0 : Math.min(0.25, (0.35 * prevLen) / length);
      let t1 = pinned[nextIdx] ? 0 : Math.min(0.25, (0.35 * nextLen) / length);
      if (t0 + t1 > 0.5) {
        const s = 0.5 / (t0 + t1);
        t0 *= s;
        t1 *= s;
      }
      nextRing.push(pinned[i] ? cur[i] : lerpPoint(cur[i], cur[nextIdx], t0));
      if (!pinned[nextIdx]) {
        nextRing.push(lerpPoint(cur[i], cur[nextIdx], 1 - t1));
      }
    }
    if (nextRing.length < 3) return ring;
    cur = nextRing;
  }

  const out = unprojectLocal(cur, lon0, lat0, scaleX);
  out.push(out[0]);
  return out;
}

/** Clamped, corner-preserving Chaikin smoothing for manually-traced curved line strings. */
export function smoothCurvedLine(line: Position[], passes = 2): Position[] {
  if (line.length < 4 || line.length > 200 || passes <= 0) return line;
  const { local, lon0, lat0, scaleX } = projectLocal(line);
  if (!hasCurve(local, false)) return line;

  let cur = local;
  for (let pass = 0; pass < passes; pass++) {
    const k = cur.length;
    const pinned = cur.map((_, i) => {
      if (i === 0 || i === k - 1) return true;
      const c = turnCosine(cur[i - 1], cur[i], cur[i + 1]);
      return c === undefined || c <= SHARP_COS || c >= STRAIGHT_COS;
    });
    const lens: number[] = [];
    for (let i = 0; i < k - 1; i++) {
      lens.push(Math.hypot(cur[i + 1][0] - cur[i][0], cur[i + 1][1] - cur[i][1]));
    }
    const nextLine: LocalPoint[] = [];
    for (let i = 0; i < k - 1; i++) {
      const length = lens[i];
      if (length < 1e-6) continue;
      const prevLen = i > 0 ? lens[i - 1] : length;
      const nextLen = i + 1 < lens.length ? lens[i + 1] : length;
      let t0 = pinned[i] ? 0 : Math.min(0.25, (0.35 * prevLen) / length);
      let t1 = pinned[i + 1] ? 0 : Math.min(0.25, (0.35 * nextLen) / length);
      if (t0 + t1 > 0.5) {
        const s = 0.5 / (t0 + t1);
        t0 *= s;
        t1 *= s;
      }
      nextLine.push(pinned[i] ? cur[i] : lerpPoint(cur[i], cur[i + 1], t0));
      if (!pinned[i + 1]) {
        nextLine.push(lerpPoint(cur[i], cur[i + 1], 1 - t1));
      }
    }
    nextLine.push(cur[k - 1]);
    cur = nextLine;
  }

  return unprojectLocal(cur, lon0, lat0, scaleX);
}

/** Smooths manually-traced curved polygons and lines while leaving sharp corners and straight edges intact. */
export function smoothMicroFeature(feature: Feature<Geometry, MicroDetailProps>): Feature<Geometry, MicroDetailProps> {
  const { geometry } = feature;
  if (geometry.type === 'Polygon') {
    let changed = false;
    const coordinates = geometry.coordinates.map((ring) => {
      const next = smoothCurvedRing(ring);
      if (next !== ring) changed = true;
      return next;
    });
    return changed ? { ...feature, geometry: { ...geometry, coordinates } } : feature;
  }
  if (geometry.type === 'MultiPolygon') {
    let changed = false;
    const coordinates = geometry.coordinates.map((poly) =>
      poly.map((ring) => {
        const next = smoothCurvedRing(ring);
        if (next !== ring) changed = true;
        return next;
      }),
    );
    return changed ? { ...feature, geometry: { ...geometry, coordinates } } : feature;
  }
  if (geometry.type === 'LineString') {
    const coordinates = smoothCurvedLine(geometry.coordinates);
    return coordinates !== geometry.coordinates ? { ...feature, geometry: { ...geometry, coordinates } } : feature;
  }
  return feature;
}

/**
 * A bump mapped as a line lies across its road, so it is short and touches no other. A longer line, or one that carries
 * on into another, is a whole calmed street, which has no bump to draw.
 */
export function withoutCalmedStreets(features: Feature<Geometry, MicroDetailProps>[]): Feature<Geometry, MicroDetailProps>[] {
  const lineOf = ({ geometry, properties }: Feature<Geometry, MicroDetailProps>) =>
    properties.micro === 'speed_bump' && geometry.type === 'LineString' ? geometry.coordinates : undefined;
  // The one line that ends at each place, or none where two do. A line on a cell's edge comes from both cells.
  const ends = new Map<string, string>();
  for (const feature of features) {
    const line = lineOf(feature);
    for (const end of line ? [line[0], line[line.length - 1]] : []) {
      ends.set(String(end), (ends.get(String(end)) ?? String(line)) === String(line) ? String(line) : '');
    }
  }
  return features.filter((feature) => {
    const line = lineOf(feature);
    if (!line) return true;
    const { local } = projectLocal(line);
    let length = 0;
    for (let i = 1; i < local.length; i++) length += Math.hypot(local[i][0] - local[i - 1][0], local[i][1] - local[i - 1][1]);
    return length <= 16 && ends.get(String(line[0])) === String(line) && ends.get(String(line[line.length - 1])) === String(line);
  });
}

/** Wires cell loading on `moveend` and returns a handler to register images on `style.load`. */
export function attachMicroDetails(map: MapLibreMap): (theme: Theme, pixelRatio: number) => void {
  let loadedKey: string | undefined;
  let requestId = 0;

  function applyResult(request: number, style: MapLibreMap['style'], key: string, features: Feature<Geometry, MicroDetailProps>[]) {
    if (request !== requestId) return;
    if (map.style !== style) return;
    if (key === loadedKey) return;
    loadedKey = key;
    const source = map.getSource(microDetailsSource) as GeoJSONSource | undefined;
    source?.setData({ type: 'FeatureCollection', features: withoutCalmedStreets(features).map(smoothMicroFeature) });
  }

  function refresh() {
    if (map.getZoom() < microDetailsFetchZoom) return;
    const style = map.style;
    const request = ++requestId;
    const bounds = map.getBounds();
    void microDetailsAround([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()])
      .then(({ key, features }) => applyResult(request, style, key, features));
  }

  map.on('moveend', refresh);

  return (theme: Theme, pixelRatio: number) => {
    const micros = microDetailImages(theme, pixelRatio);
    for (const { id, image } of micros.images) map.addImage(id, image, { pixelRatio });
    loadedKey = undefined;
    refresh();
  };
}

type MicroColors = {
  halo: string;
  coverFace: string;
  coverEdge: string;
  material: Record<PlanterMaterial, string>;
  flower: string;
  planterArea: Record<PlanterPlant, string>;
  stoneCoping: string;
  stoneCopingEdge: string;
  water: string;
  waterLit: string;
  waterDeep: string;
  ripple: string;
  sparkle: string;
  dryBasin: string;
  dryInner: string;
  litGlow: string;
  bikeBg: string;
  bikeEdge: string;
  bikeInk: string;
  bikePad: string;
  bikeRoof: string;
  bikeAwning: string;
  /** As `speedBump` in the map's palette, which the street tiles' bands have. */
  bump: string;
};

const lightColors: MicroColors = {
  halo: 'rgba(255, 255, 255, 0.92)',
  coverFace: '#9dacbd',
  coverEdge: '#8d9daf',
  material: { stone: '#a9b3c0', wood: '#b39980', terracotta: '#c48f7e', metal: '#8f9aa8' },
  flower: '#d9919c',
  planterArea: { shrub: '#bce5bd', flowers: '#cdebc4', tree: '#a8daa9' },
  stoneCoping: '#d2d8e0',
  stoneCopingEdge: '#9aa5b2',
  water: '#6cc6e4',
  waterLit: '#6cc6e4',
  waterDeep: '#47aacb',
  ripple: '#e6f8fd',
  sparkle: '#ffffff',
  dryBasin: '#dfe3e8',
  dryInner: '#c6cdd6',
  litGlow: 'rgba(79, 209, 245, 0.36)',
  bikeBg: '#f0faf8',
  bikeEdge: '#2d8a78',
  bikeInk: '#1f6f60',
  bikePad: 'rgba(58, 155, 134, 0.16)',
  bikeRoof: '#247364',
  bikeAwning: '#80c7b9',
  bump: '#becad7',
};

const darkColors: MicroColors = {
  halo: 'rgba(20, 26, 34, 0.78)',
  coverFace: '#394353',
  coverEdge: '#566378',
  material: { stone: '#5a6779', wood: '#786453', terracotta: '#865f53', metal: '#5f6e81' },
  flower: '#b0727c',
  planterArea: { shrub: '#285239', flowers: '#385741', tree: '#214530' },
  stoneCoping: '#667180',
  stoneCopingEdge: '#47505c',
  water: '#277a9c',
  waterLit: '#4fd1f5',
  waterDeep: '#1c5d7a',
  ripple: '#a6e4f7',
  sparkle: '#ffffff',
  dryBasin: '#3c434d',
  dryInner: '#4c5562',
  litGlow: 'rgba(79, 209, 245, 0.36)',
  bikeBg: '#1f363c',
  bikeEdge: '#4ca393',
  bikeInk: '#8ce0cf',
  bikePad: 'rgba(61, 143, 127, 0.24)',
  bikeRoof: '#66b8a8',
  bikeAwning: '#3d7d73',
  bump: '#566274',
};

const colors = (theme: Theme): MicroColors => (theme === 'dark' ? darkColors : lightColors);

const isMicro = (value: MicroDetailProps['micro']): ExpressionSpecification => ['==', ['get', 'micro'], value];
const isPoint: ExpressionSpecification = ['==', ['geometry-type'], 'Point'];
const isLine: ExpressionSpecification = ['==', ['geometry-type'], 'LineString'];
const isArea: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]];
const fade = (start: number): ExpressionSpecification => ['interpolate', ['linear'], ['zoom'], start, 0, start + 0.5, 1];

/** Bike parking layers show only when the Biking display layer is enabled. */
export const bikeParkingLayerIds = [
  'micro_bike_parking_area',
  'micro_bike_parking_area_edge',
  'micro_bike_parking_line',
  'micro_bike_parking',
] as const;

function bikeParkingGroundLayers(palette: MicroColors): LayerSpecification[] {
  return [
    {
      id: 'micro_bike_parking_area',
      type: 'fill',
      source: microDetailsSource,
      minzoom: microDetailZoom.bikeParkingArea,
      filter: ['all', isMicro('bicycle_parking'), isArea],
      layout: { visibility: 'none' },
      paint: { 'fill-color': palette.bikePad, 'fill-opacity': fade(microDetailZoom.bikeParkingArea) },
    },
    {
      id: 'micro_bike_parking_area_edge',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.bikeParkingArea,
      filter: ['all', isMicro('bicycle_parking'), isArea],
      layout: { 'line-join': 'round', visibility: 'none' },
      paint: {
        'line-color': palette.bikeEdge,
        'line-width': ['interpolate', ['linear'], ['zoom'], 17, 1, 20, 2],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], microDetailZoom.bikeParkingArea, 0, microDetailZoom.bikeParkingArea + 0.5, 0.75],
      },
    },
    {
      id: 'micro_bike_parking_line',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.bikeParking,
      filter: ['all', isMicro('bicycle_parking'), isLine],
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
      paint: {
        'line-color': palette.bikeEdge,
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17.5, 2.2, 19, 5, 20, 9],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], microDetailZoom.bikeParking, 0, microDetailZoom.bikeParking + 0.5, 0.85],
      },
    },
  ];
}

// A planter mapped as a line is a row of boxes, not one long hedge. Dashes are counted in line
// widths, so the edge's are shorter by how much wider it is, and both break in the same places.
const planterDashes = [1.7, 0.7];
const planterEdgeDashes = [1, 0.41];

function planterGroundLayers(palette: MicroColors): LayerSpecification[] {
  const edgeColor: ExpressionSpecification = ['match', ['get', 'material'],
    'wood', palette.material.wood,
    'terracotta', palette.material.terracotta,
    'metal', palette.material.metal,
    palette.material.stone];
  const areaFill: ExpressionSpecification = ['match', ['get', 'plant'],
    'flowers', palette.planterArea.flowers,
    'tree', palette.planterArea.tree,
    palette.planterArea.shrub];
  const lineFill: ExpressionSpecification = ['match', ['get', 'plant'],
    'flowers', palette.planterArea.flowers,
    'tree', palette.planterArea.tree,
    palette.planterArea.shrub];
  return [
    {
      id: 'micro_planters_area',
      type: 'fill',
      source: microDetailsSource,
      minzoom: microDetailZoom.planterArea,
      filter: ['all', isMicro('planter'), isArea],
      paint: { 'fill-color': areaFill, 'fill-opacity': fade(microDetailZoom.planterArea) },
    },
    {
      id: 'micro_planters_area_edge',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.planterArea,
      filter: ['all', isMicro('planter'), isArea],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': edgeColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 17, 1.2, 19, 2.2, 20, 3.2],
        'line-opacity': fade(microDetailZoom.planterArea),
      },
    },
    {
      id: 'micro_planters_line_edge',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.planter,
      filter: ['all', isMicro('planter'), isLine],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': edgeColor,
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17.5, 3.4, 19, 7.5, 20, 13],
        'line-dasharray': planterEdgeDashes,
        'line-opacity': fade(microDetailZoom.planter),
      },
    },
    {
      id: 'micro_planters_line',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.planter,
      filter: ['all', isMicro('planter'), isLine],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': lineFill,
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17.5, 2, 19, 4.4, 20, 8],
        'line-dasharray': planterDashes,
        'line-opacity': fade(microDetailZoom.planter),
      },
    },
  ];
}

function fountainGroundLayers(palette: MicroColors, theme: Theme): LayerSpecification[] {
  return [
    {
      id: 'micro_fountains_area',
      type: 'fill',
      source: microDetailsSource,
      minzoom: microDetailZoom.fountainArea,
      filter: ['all', isMicro('fountain'), isArea],
      paint: {
        'fill-color': ['case',
          ['==', ['get', 'style'], 'dry'], palette.dryBasin,
          ['all', ['literal', theme === 'dark'], ['==', ['get', 'lit'], true]], palette.waterLit,
          palette.water],
        'fill-opacity': fade(microDetailZoom.fountainArea),
      },
    },
    {
      id: 'micro_fountains_area_edge',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.fountainArea,
      filter: ['all', isMicro('fountain'), isArea],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': ['case',
          ['==', ['get', 'style'], 'dry'], palette.dryInner,
          ['==', ['get', 'style'], 'splash'], palette.ripple,
          palette.stoneCopingEdge],
        'line-width': ['interpolate', ['linear'], ['zoom'], 16.5, 1.1, 19, 2.2, 20, 3.2],
        'line-opacity': fade(microDetailZoom.fountainArea),
      },
    },
  ];
}

const bumpWidth = (pixelsPerMetre: number): ExpressionSpecification => ['match', ['get', 'style'],
  'hump', 3.5 * pixelsPerMetre,
  'table', 6 * pixelsPerMetre,
  'cushion', 2.2 * pixelsPerMetre,
  0.8 * pixelsPerMetre];

function speedBumpGroundLayers(palette: MicroColors): LayerSpecification[] {
  return [
    {
      id: 'micro_speed_bumps_area',
      type: 'fill',
      source: microDetailsSource,
      minzoom: microDetailZoom.speedBump,
      filter: ['all', isMicro('speed_bump'), isArea],
      paint: { 'fill-color': palette.bump, 'fill-opacity': fade(microDetailZoom.speedBump) },
    },
    {
      id: 'micro_speed_bumps_line',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.speedBump,
      filter: ['all', isMicro('speed_bump'), isLine],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': palette.bump,
        // As long along the road as the band the street tiles draw for a bump of its kind: 0.8 m, a hump 3.5 m and a
        // table 6 m.
        'line-width': ['interpolate', ['exponential', 2], ['zoom'],
          17.5, bumpWidth(3.7), 20, bumpWidth(20.8)],
        'line-dasharray': ['case', ['==', ['get', 'style'], 'rumble_strip'], ['literal', [0.3, 0.6]], ['literal', [1, 0]]],
        'line-opacity': fade(microDetailZoom.speedBump),
      },
    },
  ];
}

/** Ground shapes for mapped areas and lines: below buildings and bridges, above streets and sidewalks. */
export function microDetailGroundLayers(theme: Theme, enabled = true): LayerSpecification[] {
  if (!enabled) return [];
  const palette = colors(theme);
  return [
    ...bikeParkingGroundLayers(palette),
    ...planterGroundLayers(palette),
    ...fountainGroundLayers(palette, theme),
  ];
}

/** Mapped bumps lie on the road under its paint, so a raised crosswalk keeps its bars. */
export function microBumpLayers(theme: Theme, enabled = true): LayerSpecification[] {
  return enabled ? speedBumpGroundLayers(colors(theme)) : [];
}

const commonSymbolLayout = {
  'icon-allow-overlap': false,
  'icon-padding': 1,
  'icon-pitch-alignment': 'map' as const,
  'icon-rotation-alignment': 'map' as const,
};

function manholeSymbolLayer(): LayerSpecification {
  return {
    id: 'micro_manholes',
    type: 'symbol',
    source: microDetailsSource,
    minzoom: microDetailZoom.manhole,
    filter: ['all', isMicro('manhole'), isPoint],
    layout: {
      ...commonSymbolLayout,
      'icon-image': ['concat', 'wayline-micro-manhole-', ['coalesce', ['get', 'kind'], 'default'], '-', ['coalesce', ['get', 'shape'], 'round']],
      // A cover is some 80 cm across.
      'icon-size': ['interpolate', ['exponential', 2], ['zoom'], 18.5, 0.14, 21, 0.78],
    },
    paint: { 'icon-opacity': ['interpolate', ['linear'], ['zoom'], microDetailZoom.manhole, 0, microDetailZoom.manhole + 0.7, 0.9] },
  };
}

function planterSymbolLayer(): LayerSpecification {
  return {
    id: 'micro_planters',
    type: 'symbol',
    source: microDetailsSource,
    minzoom: microDetailZoom.planter,
    // A planter mapped as an area is its own outline, with no icon on it.
    filter: ['all', isMicro('planter'), isPoint],
    layout: {
      ...commonSymbolLayout,
      'icon-image': ['concat', 'wayline-micro-planter-',
        ['coalesce', ['get', 'material'], 'stone'], '-',
        ['coalesce', ['get', 'plant'], 'shrub'], '-',
        ['coalesce', ['get', 'shape'], 'round']],
      // About 1.2 m across.
      'icon-size': ['interpolate', ['exponential', 2], ['zoom'], 17.5, 0.16, 19, 0.3, 21, 1.1],
    },
    paint: { 'icon-opacity': fade(microDetailZoom.planter) },
  };
}

function fountainSymbolLayer(theme: Theme): LayerSpecification {
  const litSuffix: ExpressionSpecification = theme === 'dark'
    ? ['case', ['all', ['==', ['get', 'lit'], true], ['!=', ['get', 'style'], 'dry']], '-lit', '']
    : ['literal', ''];
  const fountainIcon: ExpressionSpecification = ['case',
    isArea,
    ['concat', 'wayline-micro-fountain-spray', litSuffix],
    [
      'concat',
      'wayline-micro-fountain-',
      ['match', ['get', 'style'],
        'splash', 'splash',
        'drinking', 'drinking',
        'wall', 'wall',
        'dry', 'dry',
        'tiered', ['case', ['==', ['get', 'shape'], 'square'], 'tiered-square', 'tiered-round'],
        ['case', ['==', ['get', 'shape'], 'square'], 'classic-square', 'classic-round']],
      litSuffix,
    ],
  ];
  return {
    id: 'micro_fountains',
    type: 'symbol',
    source: microDetailsSource,
    minzoom: microDetailZoom.fountain,
    filter: ['all', isMicro('fountain'), ['any', isPoint, ['all', isArea, ['!=', ['get', 'style'], 'dry']]]],
    layout: {
      ...commonSymbolLayout,
      'icon-image': fountainIcon,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 17, 0.7, 18.5, 0.95, 20, 1.25],
    },
    paint: { 'icon-opacity': fade(microDetailZoom.fountain) },
  };
}

function bikeParkingSymbolLayer(): LayerSpecification {
  const bikeIcon: ExpressionSpecification = [
    'concat',
    'wayline-micro-bike-',
    ['match', ['get', 'style'],
      'wall_loops', 'wall_loops',
      'shed', 'shed',
      'lockers', 'lockers',
      'building', 'building',
      'two_tier', 'two_tier',
      'cargo', 'cargo',
      'stands'],
    ['case',
      ['all',
        ['==', ['get', 'covered'], true],
        ['!', ['in', ['coalesce', ['get', 'style'], 'stands'], ['literal', ['shed', 'lockers', 'building']]]]],
      '-covered',
      ''],
  ];
  // Keep ['zoom'] as the sole input of the top-level interpolate; apply capacity bucket inside each stop.
  const bikeSizeAt = (base: number): ExpressionSpecification =>
    ['match', ['get', 'size'], 'l', base * 1.2, 'm', base * 1.08, base];
  return {
    id: 'micro_bike_parking',
    type: 'symbol',
    source: microDetailsSource,
    minzoom: microDetailZoom.bikeParking,
    filter: ['all', isMicro('bicycle_parking'), ['any', isPoint, isArea]],
    layout: {
      ...commonSymbolLayout,
      visibility: 'none',
      'icon-image': bikeIcon,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 17.5, bikeSizeAt(0.68), 18.5, bikeSizeAt(0.92), 20, bikeSizeAt(1.18)],
    },
    paint: { 'icon-opacity': fade(microDetailZoom.bikeParking) },
  };
}

function speedBumpSymbolLayer(): LayerSpecification {
  return {
    id: 'micro_speed_bumps',
    type: 'symbol',
    source: microDetailsSource,
    minzoom: microDetailZoom.speedBump,
    // The street tiles draw the rest as bands on the road. A dip is no bump, so it keeps its sign.
    filter: ['all', isMicro('speed_bump'), isPoint, ['==', ['get', 'style'], 'dip']],
    layout: {
      ...commonSymbolLayout,
      'icon-image': speedDipImageId,
      'icon-rotate': ['coalesce', ['get', 'bearing'], 0],
      'icon-size': ['interpolate', ['exponential', 2], ['zoom'], 17.5, 0.52, 18.5, 0.85, 20, 1.65],
    },
    paint: { 'icon-opacity': fade(microDetailZoom.speedBump) },
  };
}

/** Small tag-driven icons placed below all labels and pins, never displacing them. */
export function microDetailSymbolLayers(theme: Theme, enabled = true): LayerSpecification[] {
  if (!enabled) return [];
  return [
    manholeSymbolLayer(),
    planterSymbolLayer(),
    fountainSymbolLayer(theme),
    bikeParkingSymbolLayer(),
    speedBumpSymbolLayer(),
  ];
}

export type MicroDrawing = Pick<CanvasRenderingContext2D,
  'beginPath' | 'moveTo' | 'lineTo' | 'arc' | 'arcTo' | 'closePath' | 'fill' | 'stroke' | 'quadraticCurveTo'
  | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap' | 'lineJoin' | 'save' | 'restore'>;

function roundRect(ctx: MicroDrawing, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function disc(ctx: MicroDrawing, cx: number, cy: number, r: number) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
}

function ring(ctx: MicroDrawing, cx: number, cy: number, r: number) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
}

/** A flush cover, a shade off the road's own colour. A drain's is a grate; the other kinds look alike. */
export function drawManhole(ctx: MicroDrawing, kind: ManholeKind, shape: ManholeShape, theme: Theme) {
  const c = colors(theme);
  const m = manholeSize / 2;
  ctx.fillStyle = c.coverFace;
  ctx.strokeStyle = c.coverEdge;
  ctx.lineWidth = 3.5;
  if (shape === 'square') {
    roundRect(ctx, 4, 4, manholeSize - 8, manholeSize - 8, 4);
    ctx.fill();
    ctx.stroke();
  } else {
    disc(ctx, m, m, 21);
    ring(ctx, m, m, 19.5);
  }
  if (kind !== 'drain') return;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  for (const dx of [-8, 0, 8]) {
    ctx.beginPath();
    ctx.moveTo(m + dx, m - 9);
    ctx.lineTo(m + dx, m + 9);
    ctx.stroke();
  }
}

/** A planter seen from above: a thin rim around flat green, as the map draws one mapped as an area. */
export function drawPlanter(ctx: MicroDrawing, material: PlanterMaterial, plant: PlanterPlant, shape: PlanterShape, theme: Theme) {
  const c = colors(theme);
  const m = planterSize / 2;
  const green = c.planterArea[plant];
  if (shape === 'box') {
    ctx.fillStyle = c.material[material];
    roundRect(ctx, 3, 7, planterSize - 6, planterSize - 14, 6);
    ctx.fill();
    ctx.fillStyle = green;
    roundRect(ctx, 9, 13, planterSize - 18, planterSize - 26, 3);
    ctx.fill();
  } else {
    ctx.fillStyle = c.material[material];
    disc(ctx, m, m, 21);
    ctx.fillStyle = green;
    disc(ctx, m, m, 14);
  }
  if (plant === 'tree') {
    ctx.strokeStyle = c.material[material];
    ctx.lineWidth = 2.5;
    ring(ctx, m, m, 7);
  } else if (plant === 'flowers') {
    ctx.fillStyle = c.flower;
    for (const [dx, dy] of [[-7, -2], [1, 4], [7, -4]]) disc(ctx, m + dx, m + dy, 3);
  }
}

function drawSplashFountain(ctx: MicroDrawing, m: number, c: MicroColors, water: string) {
  ctx.fillStyle = c.halo;
  disc(ctx, m, m, 8.2);
  ctx.fillStyle = water;
  disc(ctx, m, m, 7.0);
  ctx.strokeStyle = c.ripple;
  ctx.lineWidth = 0.9;
  ring(ctx, m, m, 5.2);
  ctx.fillStyle = c.sparkle;
  for (const [dx, dy, r] of [[0, 0, 1.5], [-3.1, -2.5, 0.95], [3.1, -2.5, 0.95], [-3.1, 2.5, 0.95], [3.1, 2.5, 0.95]]) {
    disc(ctx, m + dx, m + dy, r);
  }
}

function drawDrinkingFountain(ctx: MicroDrawing, m: number, c: MicroColors, water: string) {
  ctx.fillStyle = c.halo;
  disc(ctx, m, m, 7.4);
  ctx.fillStyle = c.stoneCopingEdge;
  disc(ctx, m, m, 6.4);
  ctx.fillStyle = water;
  disc(ctx, m, m, 5.0);
  ctx.strokeStyle = c.sparkle;
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(m - 2.3, m + 1.8);
  ctx.quadraticCurveTo(m - 0.3, m - 3.6, m + 2.4, m - 0.4);
  ctx.stroke();
  ctx.fillStyle = c.sparkle;
  disc(ctx, m + 2.4, m - 0.4, 0.9);
}

function drawWallFountain(ctx: MicroDrawing, m: number, c: MicroColors, water: string) {
  ctx.fillStyle = c.halo;
  roundRect(ctx, 2, 2.5, fountainSize - 4, 6.0, 2.2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(m, 7.8, 7.5, 0, Math.PI);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = c.stoneCopingEdge;
  roundRect(ctx, 3, 3.5, fountainSize - 6, 4, 1.5);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(m, 7.8, 6.4, 0, Math.PI);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = water;
  ctx.beginPath();
  ctx.arc(m, 8.0, 5.1, 0, Math.PI);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = c.sparkle;
  ctx.lineWidth = 1.1;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(m, 6.5);
  ctx.lineTo(m, 10.6);
  ctx.stroke();
  ctx.fillStyle = c.sparkle;
  disc(ctx, m, 11.2, 0.95);
}

function drawDryFountain(ctx: MicroDrawing, m: number, c: MicroColors) {
  ctx.fillStyle = c.halo;
  disc(ctx, m, m, 8.2);
  ctx.fillStyle = c.stoneCopingEdge;
  disc(ctx, m, m, 7.2);
  ctx.fillStyle = c.dryBasin;
  disc(ctx, m, m, 5.7);
  ctx.strokeStyle = c.dryInner;
  ctx.lineWidth = 1.0;
  ring(ctx, m, m, 3.4);
  ctx.fillStyle = c.dryInner;
  disc(ctx, m, m, 1.5);
}

function drawBasinFountain(ctx: MicroDrawing, m: number, variant: FountainVariant, c: MicroColors, water: string) {
  const square = variant.endsWith('square');
  const tiered = variant.startsWith('tiered');
  ctx.fillStyle = c.halo;
  if (square) {
    roundRect(ctx, 1.5, 1.5, fountainSize - 3, fountainSize - 3, 3.4);
    ctx.fill();
    ctx.fillStyle = c.stoneCopingEdge;
    roundRect(ctx, 2.5, 2.5, fountainSize - 5, fountainSize - 5, 2.6);
    ctx.fill();
    ctx.fillStyle = c.stoneCoping;
    roundRect(ctx, 3.2, 3.2, fountainSize - 6.4, fountainSize - 6.4, 2.2);
    ctx.fill();
    ctx.fillStyle = water;
    roundRect(ctx, 4.4, 4.4, fountainSize - 8.8, fountainSize - 8.8, 1.6);
    ctx.fill();
  } else {
    disc(ctx, m, m, 8.6);
    ctx.fillStyle = c.stoneCopingEdge;
    disc(ctx, m, m, 7.6);
    ctx.fillStyle = c.stoneCoping;
    disc(ctx, m, m, 6.9);
    ctx.fillStyle = water;
    disc(ctx, m, m, 5.8);
  }
  ctx.strokeStyle = c.ripple;
  ctx.lineWidth = 1.0;
  ring(ctx, m, m, tiered ? 4.2 : 3.5);
  if (tiered) {
    ctx.fillStyle = c.stoneCoping;
    disc(ctx, m, m, 2.8);
    ctx.fillStyle = c.waterDeep;
    disc(ctx, m, m, 2.0);
    ctx.strokeStyle = c.sparkle;
    ctx.lineWidth = 1.0;
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      ctx.beginPath();
      ctx.moveTo(m + Math.cos(a) * 1.1, m + Math.sin(a) * 1.1);
      ctx.lineTo(m + Math.cos(a) * 3.4, m + Math.sin(a) * 3.4);
      ctx.stroke();
    }
  }
  ctx.fillStyle = c.sparkle;
  disc(ctx, m, m, 1.35);
}

/** Cute simple fountain graphic varying by style, basin shape, and dark-mode lighting. */
export function drawFountain(ctx: MicroDrawing, variant: FountainVariant, lit: boolean, theme: Theme) {
  const c = colors(theme);
  const m = fountainSize / 2;
  const glow = theme === 'dark' && lit && variant !== 'dry';
  const water = glow ? c.waterLit : c.water;
  if (glow) {
    ctx.fillStyle = c.litGlow;
    disc(ctx, m, m, 9.6);
  }
  if (variant === 'splash') return drawSplashFountain(ctx, m, c, water);
  if (variant === 'drinking') return drawDrinkingFountain(ctx, m, c, water);
  if (variant === 'wall') return drawWallFountain(ctx, m, c, water);
  if (variant === 'dry') return drawDryFountain(ctx, m, c);
  drawBasinFountain(ctx, m, variant, c, water);
}

/** Water spray ripple centered on mapped fountain polygons. */
export function drawFountainSpray(ctx: MicroDrawing, lit: boolean, theme: Theme) {
  const c = colors(theme);
  const m = fountainSize / 2;
  if (theme === 'dark' && lit) {
    ctx.fillStyle = c.litGlow;
    disc(ctx, m, m, 8.5);
  }
  ctx.strokeStyle = c.ripple;
  ctx.lineWidth = 1.1;
  ring(ctx, m, m, 5.8);
  ring(ctx, m, m, 3.2);
  ctx.fillStyle = c.sparkle;
  disc(ctx, m, m, 1.5);
}

const bikeMotifs: Record<BikeStyle, (ctx: MicroDrawing, m: number, yOff: number, c: MicroColors) => void> = {
  stands: (ctx, m, yOff) => {
    ctx.beginPath();
    ctx.moveTo(5.6, 13.6 + yOff);
    ctx.lineTo(5.6, 9.2 + yOff);
    ctx.arc(m, 9.2 + yOff, 4.4, Math.PI, 0);
    ctx.lineTo(14.4, 13.6 + yOff);
    ctx.stroke();
    ctx.lineWidth = 1.1;
    ring(ctx, 7.6, 12.2 + yOff, 1.7);
    ring(ctx, 12.4, 12.2 + yOff, 1.7);
  },
  wall_loops: (ctx, _m, yOff) => {
    ctx.beginPath();
    ctx.moveTo(4.6, 12.8 + yOff);
    ctx.quadraticCurveTo(6.4, 6.2 + yOff, 8.2, 12.8 + yOff);
    ctx.quadraticCurveTo(10.0, 6.2 + yOff, 11.8, 12.8 + yOff);
    ctx.quadraticCurveTo(13.6, 6.2 + yOff, 15.4, 12.8 + yOff);
    ctx.stroke();
  },
  shed: (ctx, m) => {
    ctx.beginPath();
    ctx.moveTo(4.3, 8.6);
    ctx.lineTo(m, 4.6);
    ctx.lineTo(15.7, 8.6);
    ctx.stroke();
    ctx.lineWidth = 1.15;
    ring(ctx, 7.2, 13.2, 2.0);
    ring(ctx, 12.8, 13.2, 2.0);
    ctx.beginPath();
    ctx.moveTo(7.2, 13.2);
    ctx.lineTo(9.8, 10.1);
    ctx.lineTo(12.8, 13.2);
    ctx.stroke();
  },
  lockers: (ctx, m) => {
    roundRect(ctx, 4.6, 5.6, 10.8, 8.8, 1.3);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(m, 5.6);
    ctx.lineTo(m, 14.4);
    ctx.stroke();
    disc(ctx, 8.2, 10.0, 0.8);
    disc(ctx, 11.8, 10.0, 0.8);
  },
  building: (ctx, m) => {
    ctx.beginPath();
    ctx.moveTo(4.5, 8.8);
    ctx.lineTo(m, 4.5);
    ctx.lineTo(15.5, 8.8);
    ctx.lineTo(15.5, 14.8);
    ctx.lineTo(4.5, 14.8);
    ctx.closePath();
    ctx.stroke();
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    ctx.moveTo(6.6, 11.8);
    ctx.lineTo(13.4, 11.8);
    ctx.stroke();
    ring(ctx, 7.8, 13.4, 1.1);
    ring(ctx, 12.2, 13.4, 1.1);
  },
  two_tier: (ctx, _m, yOff) => {
    ctx.lineWidth = 1.15;
    for (const y of [7.6 + yOff, 12.6 + yOff]) {
      ctx.beginPath();
      ctx.moveTo(4.8, y + 1.5);
      ctx.lineTo(15.2, y + 1.5);
      ctx.stroke();
      ring(ctx, 7.4, y, 1.4);
      ring(ctx, 12.6, y, 1.4);
    }
  },
  cargo: (ctx, _m, yOff, c) => {
    ctx.lineWidth = 1.2;
    ring(ctx, 6.2, 12.4 + yOff, 1.6);
    ring(ctx, 14.0, 12.0 + yOff, 2.1);
    ctx.fillStyle = c.bikeAwning;
    roundRect(ctx, 5.2, 7.5 + yOff, 4.9, 3.6, 0.9);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(10.1, 10.2 + yOff);
    ctx.lineTo(12.2, 8.2 + yOff);
    ctx.lineTo(14.0, 12.0 + yOff);
    ctx.stroke();
  },
};

/** Cute simple bike parking badge varying by rack style and cover. */
export function drawBikeParking(ctx: MicroDrawing, style: BikeStyle, covered: boolean, theme: Theme) {
  const c = colors(theme);
  const m = bikeParkingSize / 2;

  ctx.fillStyle = c.bikeEdge;
  roundRect(ctx, 1.2, 1.2, bikeParkingSize - 2.4, bikeParkingSize - 2.4, 5);
  ctx.fill();
  ctx.fillStyle = c.bikeBg;
  roundRect(ctx, 2.3, 2.3, bikeParkingSize - 4.6, bikeParkingSize - 4.6, 4);
  ctx.fill();

  const hasAwning = covered && coverableBikeStyles.includes(style);
  if (hasAwning) {
    ctx.fillStyle = c.bikeRoof;
    roundRect(ctx, 3.2, 3.0, bikeParkingSize - 6.4, 2.6, 1.2);
    ctx.fill();
  }

  ctx.strokeStyle = c.bikeInk;
  ctx.fillStyle = c.bikeInk;
  ctx.lineWidth = 1.3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  bikeMotifs[style](ctx, m, hasAwning ? 1.1 : 0, c);
}

/** A dip is no bump, so no band marks it: a quiet hollow across the road, in the map's own colours. */
export function drawSpeedDip(ctx: MicroDrawing, theme: Theme) {
  const c = colors(theme);
  ctx.fillStyle = c.bump;
  roundRect(ctx, 1, 3.5, speedBumpSize.width - 2, speedBumpSize.height - 7, 2);
  ctx.fill();
  ctx.strokeStyle = c.coverEdge;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(3, 5.5);
  ctx.lineTo(speedBumpSize.width - 3, 5.5);
  ctx.moveTo(3, speedBumpSize.height - 5.5);
  ctx.lineTo(speedBumpSize.width - 3, speedBumpSize.height - 5.5);
  ctx.stroke();
}

type RasterizeRect = (width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) => ImageData;
type Rasterize = (size: number, draw: (ctx: CanvasRenderingContext2D) => void) => ImageData;

function manholeImages(rasterize: Rasterize, theme: Theme) {
  return manholeKinds.flatMap((kind) =>
    manholeShapes.map((shape) => ({
      id: manholeImageId(kind, shape),
      image: rasterize(manholeSize, (ctx) => drawManhole(ctx, kind, shape, theme)),
    })));
}

function planterImages(rasterize: Rasterize, theme: Theme) {
  return planterMaterials.flatMap((material) =>
    planterPlants.flatMap((plant) =>
      planterShapes.map((shape) => ({
        id: planterImageId(material, plant, shape),
        image: rasterize(planterSize, (ctx) => drawPlanter(ctx, material, plant, shape, theme)),
      }))));
}

function fountainImages(rasterize: Rasterize, theme: Theme) {
  const base = fountainVariants.map((variant) => ({
    id: fountainImageId(variant, false),
    image: rasterize(fountainSize, (ctx) => drawFountain(ctx, variant, false, theme)),
  }));
  const lit = theme === 'dark'
    ? fountainVariants.filter((variant) => variant !== 'dry').map((variant) => ({
      id: fountainImageId(variant, true),
      image: rasterize(fountainSize, (ctx) => drawFountain(ctx, variant, true, theme)),
    }))
    : [];
  const sprays = theme === 'dark' ? [false, true] : [false];
  return [
    ...base,
    ...lit,
    ...sprays.map((isLit) => ({
      id: fountainSprayImageId(isLit),
      image: rasterize(fountainSize, (ctx) => drawFountainSpray(ctx, isLit, theme)),
    })),
  ];
}

function bikeParkingImages(rasterize: Rasterize, theme: Theme) {
  const base = bikeStyles.map((style) => ({
    id: bikeParkingImageId(style, false),
    image: rasterize(bikeParkingSize, (ctx) => drawBikeParking(ctx, style, false, theme)),
  }));
  const covered = coverableBikeStyles.map((style) => ({
    id: bikeParkingImageId(style, true),
    image: rasterize(bikeParkingSize, (ctx) => drawBikeParking(ctx, style, true, theme)),
  }));
  return [...base, ...covered];
}

function speedDipImages(rasterizeRect: RasterizeRect, theme: Theme) {
  return [{
    id: speedDipImageId,
    image: rasterizeRect(speedBumpSize.width, speedBumpSize.height, (ctx) => drawSpeedDip(ctx, theme)),
  }];
}

/** All micro-detail canvas images for the WebGL map, drawn at the map's pixel density. */
export function microDetailImages(theme: Theme, pixelRatio = 2) {
  const rasterizeRect: RasterizeRect = (width, height, draw) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable.');
    context.scale(pixelRatio, pixelRatio);
    draw(context);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  };
  const rasterize: Rasterize = (size, draw) => rasterizeRect(size, size, draw);
  return {
    pixelRatio,
    images: [
      ...manholeImages(rasterize, theme),
      ...planterImages(rasterize, theme),
      ...fountainImages(rasterize, theme),
      ...bikeParkingImages(rasterize, theme),
      ...speedDipImages(rasterizeRect, theme),
    ],
  };
}
