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
export type SpeedBumpStyle = 'bump' | 'hump' | 'table' | 'cushion' | 'rumble_strip' | 'dip';

export const manholeKinds: readonly ManholeKind[] = ['default', 'sewer', 'drain', 'water', 'gas', 'power', 'telecom', 'heating'];
export const manholeShapes: readonly ManholeShape[] = ['round', 'square'];
export const planterMaterials: readonly PlanterMaterial[] = ['stone', 'wood', 'terracotta', 'metal'];
export const planterPlants: readonly PlanterPlant[] = ['shrub', 'flowers', 'tree'];
export const planterShapes: readonly PlanterShape[] = ['round', 'box'];
export const fountainVariants: readonly FountainVariant[] = [
  'classic-round', 'classic-square', 'tiered-round', 'tiered-square', 'splash', 'drinking', 'wall', 'dry',
];
export const bikeStyles: readonly BikeStyle[] = ['stands', 'wall_loops', 'shed', 'lockers', 'building', 'two_tier', 'cargo'];
export const speedBumpStyles: readonly SpeedBumpStyle[] = ['bump', 'hump', 'table', 'cushion', 'rumble_strip', 'dip'];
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

export const manholeSize = 16;
export const planterSize = 18;
export const fountainSize = 20;
export const bikeParkingSize = 20;
export const speedBumpSize = { width: 22, height: 14 };

export const manholeImageId = (kind: ManholeKind, shape: ManholeShape) => `wayline-micro-manhole-${kind}-${shape}`;
export const planterImageId = (material: PlanterMaterial, plant: PlanterPlant, shape: PlanterShape) =>
  `wayline-micro-planter-${material}-${plant}-${shape}`;
export const planterSprigImageId = (plant: 'flowers' | 'tree') => `wayline-micro-planter-sprig-${plant}`;
export const fountainImageId = (variant: FountainVariant, lit = false) =>
  `wayline-micro-fountain-${variant}${lit && variant !== 'dry' ? '-lit' : ''}`;
export const fountainSprayImageId = (lit = false) => `wayline-micro-fountain-spray${lit ? '-lit' : ''}`;
export const bikeParkingImageId = (style: BikeStyle, covered = false) =>
  `wayline-micro-bike-${style}${covered && coverableBikeStyles.includes(style) ? '-covered' : ''}`;
export const speedBumpImageId = (style: SpeedBumpStyle) => `wayline-micro-bump-${style}`;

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
    source?.setData({ type: 'FeatureCollection', features: features.map(smoothMicroFeature) });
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
  iron: string;
  ironFace: string;
  ironInner: string;
  manholeTint: Record<ManholeKind, string>;
  material: Record<PlanterMaterial, string>;
  materialEdge: Record<PlanterMaterial, string>;
  soil: string;
  foliageDark: string;
  foliage: string;
  foliageLight: string;
  flowerA: string;
  flowerB: string;
  flowerC: string;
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
  bumpYellow: string;
  bumpDark: string;
  bumpAsphalt: string;
  bumpRamp: string;
  bumpStripe: string;
  bumpDip: string;
  bumpTableFill: string;
  bumpTableEdge: string;
};

const lightColors: MicroColors = {
  halo: 'rgba(255, 255, 255, 0.92)',
  iron: 'rgba(102, 118, 136, 0.55)',
  ironFace: 'rgba(132, 148, 166, 0.34)',
  ironInner: 'rgba(102, 118, 136, 0.24)',
  manholeTint: {
    default: 'rgba(92, 108, 126, 0.48)',
    sewer: 'rgba(84, 112, 110, 0.50)',
    drain: 'rgba(84, 106, 128, 0.50)',
    water: 'rgba(78, 110, 132, 0.52)',
    gas: 'rgba(122, 110, 94, 0.50)',
    power: 'rgba(118, 110, 92, 0.50)',
    telecom: 'rgba(102, 106, 132, 0.50)',
    heating: 'rgba(124, 102, 98, 0.50)',
  },
  material: { stone: '#b8c0c9', wood: '#a97a52', terracotta: '#c67152', metal: '#6e7e8d' },
  materialEdge: { stone: '#8b95a1', wood: '#7b5536', terracotta: '#954f36', metal: '#4a5662' },
  soil: '#6e5643',
  foliageDark: '#4e9c63',
  foliage: '#6ec07a',
  foliageLight: '#9ad99f',
  flowerA: '#ee6b78',
  flowerB: '#f4b942',
  flowerC: '#ffffff',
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
  bumpYellow: '#e8b93a',
  bumpDark: '#434b56',
  bumpAsphalt: '#cfd5dd',
  bumpRamp: '#adb6c2',
  bumpStripe: '#f8f9fb',
  bumpDip: '#b8c2ce',
  bumpTableFill: 'rgba(196, 204, 214, 0.65)',
  bumpTableEdge: '#8b95a3',
};

const darkColors: MicroColors = {
  halo: 'rgba(20, 26, 34, 0.78)',
  iron: 'rgba(124, 140, 160, 0.42)',
  ironFace: 'rgba(26, 33, 42, 0.44)',
  ironInner: 'rgba(124, 140, 160, 0.22)',
  manholeTint: {
    default: 'rgba(132, 146, 164, 0.44)',
    sewer: 'rgba(120, 148, 144, 0.46)',
    drain: 'rgba(120, 142, 166, 0.46)',
    water: 'rgba(114, 148, 172, 0.48)',
    gas: 'rgba(154, 142, 122, 0.46)',
    power: 'rgba(152, 144, 120, 0.46)',
    telecom: 'rgba(136, 138, 168, 0.46)',
    heating: 'rgba(158, 134, 128, 0.46)',
  },
  material: { stone: '#7b8591', wood: '#8a6544', terracotta: '#b86e52', metal: '#5d6b78' },
  materialEdge: { stone: '#5a636e', wood: '#5e432c', terracotta: '#834a35', metal: '#3d4752' },
  soil: '#3c2f25',
  foliageDark: '#2d6e4a',
  foliage: '#459e67',
  foliageLight: '#69c286',
  flowerA: '#ff8b94',
  flowerB: '#ffd166',
  flowerC: '#fff6e8',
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
  bumpYellow: '#d6a638',
  bumpDark: '#2b313a',
  bumpAsphalt: '#596370',
  bumpRamp: '#3f4752',
  bumpStripe: '#d9dfe8',
  bumpDip: '#2e3540',
  bumpTableFill: 'rgba(92, 102, 116, 0.55)',
  bumpTableEdge: '#7d8898',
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
    palette.materialEdge.stone];
  const areaFill: ExpressionSpecification = ['match', ['get', 'plant'],
    'flowers', palette.planterArea.flowers,
    'tree', palette.planterArea.tree,
    palette.planterArea.shrub];
  const lineFill: ExpressionSpecification = ['match', ['get', 'plant'],
    'flowers', palette.planterArea.flowers,
    'tree', palette.planterArea.tree,
    palette.foliage];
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

function speedBumpGroundLayers(palette: MicroColors): LayerSpecification[] {
  return [
    {
      id: 'micro_speed_bumps_area',
      type: 'fill',
      source: microDetailsSource,
      minzoom: microDetailZoom.speedBump,
      filter: ['all', isMicro('speed_bump'), isArea],
      paint: { 'fill-color': palette.bumpTableFill, 'fill-opacity': fade(microDetailZoom.speedBump) },
    },
    {
      id: 'micro_speed_bumps_area_edge',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.speedBump,
      filter: ['all', isMicro('speed_bump'), isArea],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': palette.bumpTableEdge,
        'line-width': ['interpolate', ['linear'], ['zoom'], 17.5, 1, 19, 1.8, 20, 2.6],
        'line-dasharray': [2, 1.2],
        'line-opacity': fade(microDetailZoom.speedBump),
      },
    },
    {
      id: 'micro_speed_bumps_line',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.speedBump,
      filter: ['all', isMicro('speed_bump'), isLine],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['case', ['==', ['get', 'style'], 'rumble_strip'], palette.bumpYellow, palette.bumpTableEdge],
        'line-width': ['interpolate', ['linear'], ['zoom'], 17.5, 2.2, 19, 3.6, 20, 5.2],
        'line-dasharray': ['case', ['==', ['get', 'style'], 'rumble_strip'], ['literal', [0.7, 0.9]], ['literal', [1.4, 0.8]]],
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
    ...speedBumpGroundLayers(palette),
  ];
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
      'icon-size': ['interpolate', ['linear'], ['zoom'], 18.5, 0.5, 19.5, 0.72, 20.5, 0.95],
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
    filter: ['all', isMicro('planter'), ['any', isPoint, ['all', isArea, ['in', ['get', 'plant'], ['literal', ['flowers', 'tree']]]]]],
    layout: {
      ...commonSymbolLayout,
      'icon-image': ['case',
        isArea,
        ['concat', 'wayline-micro-planter-sprig-', ['get', 'plant']],
        ['concat', 'wayline-micro-planter-',
          ['coalesce', ['get', 'material'], 'stone'], '-',
          ['coalesce', ['get', 'plant'], 'shrub'], '-',
          ['coalesce', ['get', 'shape'], 'round']]],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 17.5, 0.65, 18.5, 0.9, 20, 1.2],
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
  const bumpIcon: ExpressionSpecification = [
    'concat',
    'wayline-micro-bump-',
    ['match', ['get', 'style'],
      'hump', 'hump',
      'table', 'table',
      'cushion', 'cushion',
      'rumble_strip', 'rumble_strip',
      'dip', 'dip',
      'bump'],
  ];
  return {
    id: 'micro_speed_bumps',
    type: 'symbol',
    source: microDetailsSource,
    minzoom: microDetailZoom.speedBump,
    filter: ['all', isMicro('speed_bump'), isPoint],
    layout: {
      ...commonSymbolLayout,
      'icon-image': bumpIcon,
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

function drawManholeFrame(ctx: MicroDrawing, shape: ManholeShape, c: MicroColors) {
  const m = manholeSize / 2;
  if (shape === 'square') {
    ctx.fillStyle = c.ironFace;
    roundRect(ctx, 2.6, 2.6, manholeSize - 5.2, manholeSize - 5.2, 1.4);
    ctx.fill();
    ctx.strokeStyle = c.iron;
    ctx.lineWidth = 0.85;
    roundRect(ctx, 2.6, 2.6, manholeSize - 5.2, manholeSize - 5.2, 1.4);
    ctx.stroke();
    ctx.strokeStyle = c.ironInner;
    ctx.lineWidth = 0.55;
    roundRect(ctx, 4.0, 4.0, manholeSize - 8.0, manholeSize - 8.0, 0.8);
    ctx.stroke();
    return;
  }
  ctx.fillStyle = c.ironFace;
  disc(ctx, m, m, 5.4);
  ctx.strokeStyle = c.iron;
  ctx.lineWidth = 0.85;
  ring(ctx, m, m, 5.4);
  ctx.strokeStyle = c.ironInner;
  ctx.lineWidth = 0.55;
  ring(ctx, m, m, 3.8);
}

const manholeMotifs: Record<ManholeKind, (ctx: MicroDrawing, m: number) => void> = {
  default: (ctx, m) => {
    ctx.beginPath();
    ctx.moveTo(m - 1.7, m);
    ctx.lineTo(m + 1.7, m);
    ctx.moveTo(m, m - 1.7);
    ctx.lineTo(m, m + 1.7);
    ctx.stroke();
  },
  sewer: (ctx, m) => {
    for (const dy of [-0.9, 0.9]) {
      ctx.beginPath();
      ctx.moveTo(m - 1.9, m + dy);
      ctx.quadraticCurveTo(m - 0.9, m + dy - 0.65, m, m + dy);
      ctx.quadraticCurveTo(m + 0.9, m + dy + 0.65, m + 1.9, m + dy);
      ctx.stroke();
    }
  },
  drain: (ctx, m) => {
    for (const dx of [-1.3, 0, 1.3]) {
      ctx.beginPath();
      ctx.moveTo(m + dx, m - 1.7);
      ctx.lineTo(m + dx, m + 1.7);
      ctx.stroke();
    }
  },
  water: (ctx, m) => {
    ctx.beginPath();
    ctx.moveTo(m, m - 1.9);
    ctx.quadraticCurveTo(m + 2.1, m + 0.3, m, m + 1.8);
    ctx.quadraticCurveTo(m - 2.1, m + 0.3, m, m - 1.9);
    ctx.closePath();
    ctx.stroke();
  },
  gas: (ctx, m) => {
    ctx.beginPath();
    ctx.moveTo(m, m - 1.8);
    ctx.lineTo(m + 1.6, m);
    ctx.lineTo(m, m + 1.8);
    ctx.lineTo(m - 1.6, m);
    ctx.closePath();
    ctx.stroke();
  },
  power: (ctx, m) => {
    ctx.beginPath();
    ctx.moveTo(m + 0.5, m - 1.9);
    ctx.lineTo(m - 0.9, m + 0.1);
    ctx.lineTo(m + 0.9, m - 0.1);
    ctx.lineTo(m - 0.5, m + 1.9);
    ctx.stroke();
  },
  telecom: (ctx, m) => {
    disc(ctx, m, m + 1.0, 0.45);
    ctx.beginPath();
    ctx.arc(m, m + 1.0, 1.5, Math.PI * 1.18, Math.PI * 1.82);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(m, m + 1.0, 2.5, Math.PI * 1.22, Math.PI * 1.78);
    ctx.stroke();
  },
  heating: (ctx, m) => {
    for (const dx of [-0.9, 0.9]) {
      ctx.beginPath();
      ctx.moveTo(m + dx, m + 1.7);
      ctx.quadraticCurveTo(m + dx - 0.55, m + 0.4, m + dx, m - 0.4);
      ctx.quadraticCurveTo(m + dx + 0.55, m - 1.1, m + dx, m - 1.8);
      ctx.stroke();
    }
  },
};

/** Plain, flush manhole cover with subtle linework matching the pavement style. */
export function drawManhole(ctx: MicroDrawing, kind: ManholeKind, shape: ManholeShape, theme: Theme) {
  const c = colors(theme);
  const m = manholeSize / 2;
  const accent = c.manholeTint[kind];

  drawManholeFrame(ctx, shape, c);

  ctx.strokeStyle = accent;
  ctx.fillStyle = accent;
  ctx.lineWidth = 0.75;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  manholeMotifs[kind](ctx, m);
}

function drawTreeCanopy(ctx: MicroDrawing, m: number, c: MicroColors, scale: number) {
  ctx.fillStyle = c.foliageDark;
  disc(ctx, m, m, 4.9 * scale);
  ctx.fillStyle = c.foliage;
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    disc(ctx, m + Math.cos(a) * 2.1 * scale, m + Math.sin(a) * 2.1 * scale, 2.3 * scale);
  }
  ctx.fillStyle = c.foliageLight;
  disc(ctx, m - 0.9 * scale, m - 0.9 * scale, 2.1 * scale);
}

function drawShrubRosette(ctx: MicroDrawing, m: number, c: MicroColors, scale: number) {
  ctx.fillStyle = c.foliageDark;
  disc(ctx, m, m, 4.2 * scale);
  ctx.fillStyle = c.foliage;
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
    disc(ctx, m + Math.cos(a) * 1.8 * scale, m + Math.sin(a) * 1.8 * scale, 1.9 * scale);
  }
  ctx.fillStyle = c.foliageLight;
  disc(ctx, m, m, 1.6 * scale);
}

function drawFlowerBlossoms(ctx: MicroDrawing, m: number, c: MicroColors, scale: number) {
  const blossoms: [number, number, string][] = [
    [-1.9, -1.3, c.flowerA],
    [2.0, -0.9, c.flowerB],
    [-0.6, 2.1, c.flowerA],
    [1.4, 1.7, c.flowerC],
    [0.2, -2.0, c.flowerC],
  ];
  for (const [dx, dy, color] of blossoms) {
    ctx.fillStyle = color;
    disc(ctx, m + dx * scale, m + dy * scale, 1.05 * scale);
  }
}

function drawFoliage(ctx: MicroDrawing, m: number, plant: PlanterPlant, theme: Theme, scale = 1) {
  const c = colors(theme);
  if (plant === 'tree') {
    drawTreeCanopy(ctx, m, c, scale);
    return;
  }
  drawShrubRosette(ctx, m, c, scale);
  if (plant === 'flowers') drawFlowerBlossoms(ctx, m, c, scale);
}

/** Cute planter pot or box with material-colored container and layered foliage. */
export function drawPlanter(ctx: MicroDrawing, material: PlanterMaterial, plant: PlanterPlant, shape: PlanterShape, theme: Theme) {
  const c = colors(theme);
  const m = planterSize / 2;
  ctx.fillStyle = c.halo;
  if (shape === 'box') {
    roundRect(ctx, 1, 1.5, planterSize - 2, planterSize - 3, 3.2);
    ctx.fill();
    ctx.fillStyle = c.materialEdge[material];
    roundRect(ctx, 2, 2.5, planterSize - 4, planterSize - 5, 2.4);
    ctx.fill();
    ctx.fillStyle = c.material[material];
    roundRect(ctx, 2.8, 3.3, planterSize - 5.6, planterSize - 6.6, 1.9);
    ctx.fill();
    ctx.fillStyle = c.soil;
    roundRect(ctx, 4.1, 4.6, planterSize - 8.2, planterSize - 9.2, 1.2);
    ctx.fill();
  } else {
    disc(ctx, m, m, 7.8);
    ctx.fillStyle = c.materialEdge[material];
    disc(ctx, m, m, 6.9);
    ctx.fillStyle = c.material[material];
    disc(ctx, m, m, 6.0);
    ctx.fillStyle = c.soil;
    disc(ctx, m, m, 4.7);
  }
  drawFoliage(ctx, m, plant, theme, shape === 'box' ? 0.92 : 0.98);
}

/** Potless flower or tree sprig centered on mapped planter polygons. */
export function drawPlanterSprig(ctx: MicroDrawing, plant: 'flowers' | 'tree', theme: Theme) {
  drawFoliage(ctx, planterSize / 2, plant, theme, 1.15);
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

const speedBumpMotifs: Record<SpeedBumpStyle, (ctx: MicroDrawing, w: number, h: number, c: MicroColors) => void> = {
  bump: (ctx, w, h, c) => {
    const x = 1.5;
    const y = h / 2 - 2.6;
    const bw = w - 3;
    const bh = 5.2;
    ctx.fillStyle = c.bumpDark;
    roundRect(ctx, x, y, bw, bh, 2.2);
    ctx.fill();
    ctx.fillStyle = c.bumpYellow;
    for (const sx of [2.5, 8.2, 13.9]) {
      roundRect(ctx, sx, y + 0.8, 3.6, bh - 1.6, 0.8);
      ctx.fill();
    }
    ctx.strokeStyle = c.bumpDark;
    ctx.lineWidth = 0.7;
    roundRect(ctx, x, y, bw, bh, 2.2);
    ctx.stroke();
  },
  hump: (ctx, w, h, c) => {
    const x = 1.2;
    const y = h / 2 - 3.6;
    const bw = w - 2.4;
    const bh = 7.2;
    ctx.fillStyle = c.bumpRamp;
    roundRect(ctx, x, y, bw, bh, 2.6);
    ctx.fill();
    ctx.fillStyle = c.bumpAsphalt;
    roundRect(ctx, x + 0.8, y + 1.1, bw - 1.6, bh - 2.2, 1.8);
    ctx.fill();
    ctx.strokeStyle = c.bumpStripe;
    ctx.lineWidth = 1.15;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const cx of [6, 11, 16]) {
      ctx.beginPath();
      ctx.moveTo(cx - 1.5, y + 4.4);
      ctx.lineTo(cx, y + 2.6);
      ctx.lineTo(cx + 1.5, y + 4.4);
      ctx.stroke();
    }
  },
  table: (ctx, w, h, c) => {
    const x = 1.2;
    const y = 1.8;
    const bw = w - 2.4;
    const bh = h - 3.6;
    ctx.fillStyle = c.bumpRamp;
    roundRect(ctx, x, y, bw, bh, 2);
    ctx.fill();
    ctx.fillStyle = c.bumpAsphalt;
    roundRect(ctx, x + 0.8, y + 1.8, bw - 1.6, bh - 3.6, 1);
    ctx.fill();
    ctx.strokeStyle = c.bumpTableEdge;
    ctx.lineWidth = 0.85;
    roundRect(ctx, x, y, bw, bh, 2);
    ctx.stroke();
    ctx.strokeStyle = c.bumpStripe;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 2.2, y + 1.1);
    ctx.lineTo(x + bw - 2.2, y + 1.1);
    ctx.moveTo(x + 2.2, y + bh - 1.1);
    ctx.lineTo(x + bw - 2.2, y + bh - 1.1);
    ctx.stroke();
  },
  cushion: (ctx, w, h, c) => {
    const bh = 7.4;
    const y = h / 2 - bh / 2;
    const pw = 8;
    for (const px of [1.8, w - 1.8 - pw]) {
      ctx.fillStyle = c.bumpRamp;
      roundRect(ctx, px, y, pw, bh, 1.8);
      ctx.fill();
      ctx.fillStyle = c.bumpAsphalt;
      roundRect(ctx, px + 0.8, y + 0.9, pw - 1.6, bh - 1.8, 1.1);
      ctx.fill();
      ctx.fillStyle = c.bumpStripe;
      ctx.beginPath();
      ctx.moveTo(px + pw / 2 - 1.4, y + 4.4);
      ctx.lineTo(px + pw / 2, y + 2.4);
      ctx.lineTo(px + pw / 2 + 1.4, y + 4.4);
      ctx.closePath();
      ctx.fill();
    }
  },
  rumble_strip: (ctx, w, h, c) => {
    const x = 1.8;
    const bw = w - 3.6;
    ctx.fillStyle = c.bumpDark;
    for (const sy of [h / 2 - 4.2, h / 2 - 0.9, h / 2 + 2.4]) {
      roundRect(ctx, x, sy, bw, 1.8, 0.8);
      ctx.fill();
    }
    ctx.fillStyle = c.bumpYellow;
    for (const sy of [h / 2 - 3.9, h / 2 - 0.6, h / 2 + 2.7]) {
      roundRect(ctx, x + 0.7, sy, bw - 1.4, 1.2, 0.5);
      ctx.fill();
    }
  },
  dip: (ctx, w, h, c) => {
    const x = 1.4;
    const y = h / 2 - 3.4;
    const bw = w - 2.8;
    const bh = 6.8;
    ctx.fillStyle = c.bumpDip;
    roundRect(ctx, x, y, bw, bh, 2);
    ctx.fill();
    ctx.strokeStyle = c.bumpDark;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x + 2, y + 1.4);
    ctx.lineTo(x + bw - 2, y + 1.4);
    ctx.moveTo(x + 2, y + bh - 1.4);
    ctx.lineTo(x + bw - 2, y + bh - 1.4);
    ctx.stroke();
    ctx.strokeStyle = c.bumpStripe;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(w / 2 - 2.2, y + 2.6);
    ctx.lineTo(w / 2, y + 4.4);
    ctx.lineTo(w / 2 + 2.2, y + 2.6);
    ctx.stroke();
  },
};

/** Simple, pavement-aligned speed bump graphic drawn horizontally across the road at 0°. */
export function drawSpeedBump(ctx: MicroDrawing, style: SpeedBumpStyle, theme: Theme) {
  const c = colors(theme);
  speedBumpMotifs[style](ctx, speedBumpSize.width, speedBumpSize.height, c);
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
  const potted = planterMaterials.flatMap((material) =>
    planterPlants.flatMap((plant) =>
      planterShapes.map((shape) => ({
        id: planterImageId(material, plant, shape),
        image: rasterize(planterSize, (ctx) => drawPlanter(ctx, material, plant, shape, theme)),
      }))));
  const sprigs = (['flowers', 'tree'] as const).map((plant) => ({
    id: planterSprigImageId(plant),
    image: rasterize(planterSize, (ctx) => drawPlanterSprig(ctx, plant, theme)),
  }));
  return [...potted, ...sprigs];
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

function speedBumpImages(rasterizeRect: RasterizeRect, theme: Theme) {
  return speedBumpStyles.map((style) => ({
    id: speedBumpImageId(style),
    image: rasterizeRect(speedBumpSize.width, speedBumpSize.height, (ctx) => drawSpeedBump(ctx, style, theme)),
  }));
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
      ...speedBumpImages(rasterizeRect, theme),
    ],
  };
}
