// Cute, simple, tag-driven micro-details close to street level: manhole covers, planters, fountains and bike parking.
// The server's `micro-details` stage builds them in 0.05° grid cells.
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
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
  manhole: 18,
};
/** The web map fetches micro-details once the view nears the first zoom that shows them. */
export const microDetailsFetchZoom = microDetailZoom.fountainArea;

export type ManholeKind = 'default' | 'sewer' | 'drain' | 'water' | 'gas' | 'power' | 'telecom' | 'heating';
export type ManholeShape = 'round' | 'square';
export type PlanterMaterial = 'stone' | 'wood' | 'terracotta' | 'metal';
export type PlanterPlant = 'shrub' | 'flowers' | 'tree';
export type PlanterShape = 'round' | 'box';
export type FountainStyle = 'classic' | 'tiered' | 'splash' | 'drinking' | 'wall' | 'dry';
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
  micro: 'manhole' | 'planter' | 'fountain' | 'bicycle_parking';
  kind?: ManholeKind;
  shape?: string;
  material?: PlanterMaterial;
  plant?: PlanterPlant;
  style?: string;
  lit?: boolean;
  covered?: boolean;
  size?: 'm' | 'l';
};

export const manholeSize = 16;
export const planterSize = 18;
export const fountainSize = 20;
export const bikeParkingSize = 20;

export const manholeImageId = (kind: ManholeKind, shape: ManholeShape) => `wayline-micro-manhole-${kind}-${shape}`;
export const planterImageId = (material: PlanterMaterial, plant: PlanterPlant, shape: PlanterShape) =>
  `wayline-micro-planter-${material}-${plant}-${shape}`;
export const planterSprigImageId = (plant: 'flowers' | 'tree') => `wayline-micro-planter-sprig-${plant}`;
export const fountainImageId = (variant: FountainVariant, lit = false) =>
  `wayline-micro-fountain-${variant}${lit && variant !== 'dry' ? '-lit' : ''}`;
export const fountainSprayImageId = (lit = false) => `wayline-micro-fountain-spray${lit ? '-lit' : ''}`;
export const bikeParkingImageId = (style: BikeStyle, covered = false) =>
  `wayline-micro-bike-${style}${covered && coverableBikeStyles.includes(style) ? '-covered' : ''}`;

/** Small `0.05°` grid cells; each feature is in every cell it touches. */
export const microDetailsAround = cellLoader<MicroDetailProps>({
  directory: 'micro-details', regionalFile: microDetailsFile, maxCells: 16, firstPointCells: false,
});

export function microDetailsSourceSpec(data: GeoJSONSourceSpecification['data'] = asset(microDetailsFile)): GeoJSONSourceSpecification {
  return { type: 'geojson', data, buffer: 32, tolerance: 0.2 };
}

function colors(theme: Theme) {
  const dark = theme === 'dark';
  return {
    halo: dark ? 'rgba(20, 26, 34, 0.78)' : 'rgba(255, 255, 255, 0.92)',
    iron: dark ? '#4b5563' : '#586371',
    ironFace: dark ? '#2d343e' : '#f1f3f6',
    ironInner: dark ? '#38414e' : '#dde3ea',
    ironRing: dark ? '#7e8b9b' : '#4a5564',
    manholeTint: {
      default: dark ? '#8b98a8' : '#566270',
      sewer: dark ? '#6e9b8f' : '#3d6f62',
      drain: dark ? '#6e93b3' : '#43698c',
      water: dark ? '#5eb5df' : '#2a7fa8',
      gas: dark ? '#e2aa4f' : '#b7791f',
      power: dark ? '#e7c655' : '#a87d0e',
      telecom: dark ? '#9a9cf2' : '#5658b3',
      heating: dark ? '#ea8a74' : '#be533b',
    } satisfies Record<ManholeKind, string>,
    material: {
      stone: dark ? '#7b8591' : '#b8c0c9',
      wood: dark ? '#8a6544' : '#a97a52',
      terracotta: dark ? '#b86e52' : '#c67152',
      metal: dark ? '#5d6b78' : '#6e7e8d',
    } satisfies Record<PlanterMaterial, string>,
    materialEdge: {
      stone: dark ? '#5a636e' : '#8b95a1',
      wood: dark ? '#5e432c' : '#7b5536',
      terracotta: dark ? '#834a35' : '#954f36',
      metal: dark ? '#3d4752' : '#4a5662',
    } satisfies Record<PlanterMaterial, string>,
    soil: dark ? '#3c2f25' : '#6e5643',
    foliageDark: dark ? '#2d6e4a' : '#4e9c63',
    foliage: dark ? '#459e67' : '#6ec07a',
    foliageLight: dark ? '#69c286' : '#9ad99f',
    flowerA: dark ? '#ff8b94' : '#ee6b78',
    flowerB: dark ? '#ffd166' : '#f4b942',
    flowerC: dark ? '#fff6e8' : '#ffffff',
    planterArea: {
      shrub: dark ? '#285239' : '#bce5bd',
      flowers: dark ? '#385741' : '#cdebc4',
      tree: dark ? '#214530' : '#a8daa9',
    } satisfies Record<PlanterPlant, string>,
    stoneCoping: dark ? '#667180' : '#d2d8e0',
    stoneCopingEdge: dark ? '#47505c' : '#9aa5b2',
    water: dark ? '#277a9c' : '#6cc6e4',
    waterLit: dark ? '#4fd1f5' : '#6cc6e4',
    waterDeep: dark ? '#1c5d7a' : '#47aacb',
    ripple: dark ? '#a6e4f7' : '#e6f8fd',
    sparkle: '#ffffff',
    dryBasin: dark ? '#3c434d' : '#dfe3e8',
    dryInner: dark ? '#4c5562' : '#c6cdd6',
    litGlow: 'rgba(79, 209, 245, 0.36)',
    bikeBg: dark ? '#1f363c' : '#f0faf8',
    bikeEdge: dark ? '#4ca393' : '#2d8a78',
    bikeInk: dark ? '#8ce0cf' : '#1f6f60',
    bikePad: dark ? 'rgba(61, 143, 127, 0.24)' : 'rgba(58, 155, 134, 0.16)',
    bikeRoof: dark ? '#66b8a8' : '#247364',
    bikeAwning: dark ? '#3d7d73' : '#80c7b9',
  };
}

const isMicro = (value: MicroDetailProps['micro']): ExpressionSpecification => ['==', ['get', 'micro'], value];
const isPoint: ExpressionSpecification = ['==', ['geometry-type'], 'Point'];
const isLine: ExpressionSpecification = ['==', ['geometry-type'], 'LineString'];
const isArea: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]];
const fade = (start: number): ExpressionSpecification => ['interpolate', ['linear'], ['zoom'], start, 0, start + 0.5, 1];

/** Ground shapes for mapped areas and lines: below buildings and bridges, above streets and sidewalks. */
export function microDetailGroundLayers(theme: Theme): LayerSpecification[] {
  const palette = colors(theme);
  return [
    {
      id: 'micro_bike_parking_area',
      type: 'fill',
      source: microDetailsSource,
      minzoom: microDetailZoom.bikeParkingArea,
      filter: ['all', isMicro('bicycle_parking'), isArea],
      paint: { 'fill-color': palette.bikePad, 'fill-opacity': fade(microDetailZoom.bikeParkingArea) },
    },
    {
      id: 'micro_bike_parking_area_edge',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.bikeParkingArea,
      filter: ['all', isMicro('bicycle_parking'), isArea],
      layout: { 'line-join': 'round' },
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
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': palette.bikeEdge,
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17.5, 2.2, 19, 5, 20, 9],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], microDetailZoom.bikeParking, 0, microDetailZoom.bikeParking + 0.5, 0.85],
      },
    },
    {
      id: 'micro_planters_area',
      type: 'fill',
      source: microDetailsSource,
      minzoom: microDetailZoom.planterArea,
      filter: ['all', isMicro('planter'), isArea],
      paint: {
        'fill-color': ['match', ['get', 'plant'],
          'flowers', palette.planterArea.flowers,
          'tree', palette.planterArea.tree,
          palette.planterArea.shrub],
        'fill-opacity': fade(microDetailZoom.planterArea),
      },
    },
    {
      id: 'micro_planters_area_edge',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.planterArea,
      filter: ['all', isMicro('planter'), isArea],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'material'],
          'wood', palette.material.wood,
          'terracotta', palette.material.terracotta,
          'metal', palette.material.metal,
          palette.materialEdge.stone],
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
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'material'],
          'wood', palette.material.wood,
          'terracotta', palette.material.terracotta,
          'metal', palette.material.metal,
          palette.materialEdge.stone],
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17.5, 4.2, 19, 9.5, 20, 17],
        'line-opacity': fade(microDetailZoom.planter),
      },
    },
    {
      id: 'micro_planters_line',
      type: 'line',
      source: microDetailsSource,
      minzoom: microDetailZoom.planter,
      filter: ['all', isMicro('planter'), isLine],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'plant'],
          'flowers', palette.planterArea.flowers,
          'tree', palette.planterArea.tree,
          palette.foliage],
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17.5, 2.2, 19, 5.5, 20, 10.5],
        'line-opacity': fade(microDetailZoom.planter),
      },
    },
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

const commonSymbolLayout = {
  'icon-allow-overlap': false,
  'icon-padding': 1,
  'icon-pitch-alignment': 'map' as const,
  'icon-rotation-alignment': 'map' as const,
};

/** Small tag-driven icons placed below all labels and pins, never displacing them. */
export function microDetailSymbolLayers(theme: Theme): LayerSpecification[] {
  const dark = theme === 'dark';
  const litSuffix: ExpressionSpecification = dark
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

  return [
    {
      id: 'micro_manholes',
      type: 'symbol',
      source: microDetailsSource,
      minzoom: microDetailZoom.manhole,
      filter: ['all', isMicro('manhole'), isPoint],
      layout: {
        ...commonSymbolLayout,
        'icon-image': ['concat', 'wayline-micro-manhole-', ['coalesce', ['get', 'kind'], 'default'], '-', ['coalesce', ['get', 'shape'], 'round']],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 18, 0.65, 19, 0.9, 20, 1.2],
      },
      paint: { 'icon-opacity': fade(microDetailZoom.manhole) },
    },
    {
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
    },
    {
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
    },
    {
      id: 'micro_bike_parking',
      type: 'symbol',
      source: microDetailsSource,
      minzoom: microDetailZoom.bikeParking,
      filter: ['all', isMicro('bicycle_parking'), ['any', isPoint, isArea]],
      layout: {
        ...commonSymbolLayout,
        'icon-image': bikeIcon,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 17.5, bikeSizeAt(0.68), 18.5, bikeSizeAt(0.92), 20, bikeSizeAt(1.18)],
      },
      paint: { 'icon-opacity': fade(microDetailZoom.bikeParking) },
    },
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

/** Cute cast-iron manhole cover with segmented ring ticks and a simple utility center motif. */
export function drawManhole(ctx: MicroDrawing, kind: ManholeKind, shape: ManholeShape, theme: Theme) {
  const c = colors(theme);
  const m = manholeSize / 2;
  const accent = c.manholeTint[kind];

  ctx.fillStyle = c.halo;
  if (shape === 'square') {
    roundRect(ctx, 1, 1, manholeSize - 2, manholeSize - 2, 2.8);
    ctx.fill();
    ctx.fillStyle = c.ironFace;
    roundRect(ctx, 2, 2, manholeSize - 4, manholeSize - 4, 2);
    ctx.fill();
    ctx.strokeStyle = c.iron;
    ctx.lineWidth = 1.2;
    roundRect(ctx, 2.4, 2.4, manholeSize - 4.8, manholeSize - 4.8, 1.8);
    ctx.stroke();
    // Tiny corner rivets.
    ctx.fillStyle = c.iron;
    for (const [rx, ry] of [[4.2, 4.2], [manholeSize - 4.2, 4.2], [4.2, manholeSize - 4.2], [manholeSize - 4.2, manholeSize - 4.2]]) {
      disc(ctx, rx, ry, 0.55);
    }
  } else {
    disc(ctx, m, m, 7);
    ctx.fillStyle = c.ironFace;
    disc(ctx, m, m, 6);
    ctx.strokeStyle = c.iron;
    ctx.lineWidth = 1.2;
    ring(ctx, m, m, 5.6);
  }

  // Classic segmented radial ticks around the cover ring.
  ctx.strokeStyle = accent;
  ctx.lineWidth = 0.9;
  ctx.lineCap = 'round';
  const tickR1 = shape === 'square' ? 3.5 : 3.9;
  const tickR2 = shape === 'square' ? 4.4 : 4.9;
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    ctx.beginPath();
    ctx.moveTo(m + Math.cos(a) * tickR1, m + Math.sin(a) * tickR1);
    ctx.lineTo(m + Math.cos(a) * tickR2, m + Math.sin(a) * tickR2);
    ctx.stroke();
  }

  // Center disc + motif per utility.
  ctx.fillStyle = c.ironInner;
  disc(ctx, m, m, 3.1);
  ctx.strokeStyle = accent;
  ctx.fillStyle = accent;
  ctx.lineWidth = 0.95;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (kind) {
    case 'default':
      ctx.beginPath();
      ctx.moveTo(m - 1.8, m);
      ctx.lineTo(m + 1.8, m);
      ctx.moveTo(m, m - 1.8);
      ctx.lineTo(m, m + 1.8);
      ctx.stroke();
      disc(ctx, m, m, 0.85);
      break;
    case 'sewer':
      for (const dy of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(m - 2.1, m + dy);
        ctx.quadraticCurveTo(m - 1, m + dy - 0.8, m, m + dy);
        ctx.quadraticCurveTo(m + 1, m + dy + 0.8, m + 2.1, m + dy);
        ctx.stroke();
      }
      break;
    case 'drain':
      for (const dx of [-1.4, 0, 1.4]) {
        ctx.beginPath();
        ctx.moveTo(m + dx, m - 1.9);
        ctx.lineTo(m + dx, m + 1.9);
        ctx.stroke();
      }
      break;
    case 'water':
      ctx.beginPath();
      ctx.moveTo(m, m - 2.3);
      ctx.quadraticCurveTo(m + 2.7, m + 0.3, m, m + 2.2);
      ctx.quadraticCurveTo(m - 2.7, m + 0.3, m, m - 2.3);
      ctx.closePath();
      ctx.fill();
      break;
    case 'gas':
      ctx.beginPath();
      ctx.moveTo(m, m - 2.2);
      ctx.lineTo(m + 1.9, m);
      ctx.lineTo(m, m + 2.2);
      ctx.lineTo(m - 1.9, m);
      ctx.closePath();
      ctx.fill();
      break;
    case 'power':
      ctx.beginPath();
      ctx.moveTo(m + 0.5, m - 2.3);
      ctx.lineTo(m - 1.5, m + 0.2);
      ctx.lineTo(m + 0.2, m + 0.2);
      ctx.lineTo(m - 0.5, m + 2.3);
      ctx.lineTo(m + 1.5, m - 0.2);
      ctx.lineTo(m - 0.2, m - 0.2);
      ctx.closePath();
      ctx.fill();
      break;
    case 'telecom':
      disc(ctx, m, m + 1.2, 0.7);
      ctx.beginPath();
      ctx.arc(m, m + 1.2, 1.9, Math.PI * 1.18, Math.PI * 1.82);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(m, m + 1.2, 3.0, Math.PI * 1.22, Math.PI * 1.78);
      ctx.stroke();
      break;
    case 'heating':
      for (const dx of [-1.2, 0, 1.2]) {
        ctx.beginPath();
        ctx.moveTo(m + dx, m + 1.9);
        ctx.quadraticCurveTo(m + dx - 0.6, m + 0.5, m + dx, m - 0.5);
        ctx.quadraticCurveTo(m + dx + 0.6, m - 1.3, m + dx, m - 2.1);
        ctx.stroke();
      }
      break;
  }
}

function drawFoliage(ctx: MicroDrawing, m: number, plant: PlanterPlant, theme: Theme, scale = 1) {
  const c = colors(theme);
  if (plant === 'tree') {
    ctx.fillStyle = c.foliageDark;
    disc(ctx, m, m, 4.9 * scale);
    ctx.fillStyle = c.foliage;
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      disc(ctx, m + Math.cos(a) * 2.1 * scale, m + Math.sin(a) * 2.1 * scale, 2.3 * scale);
    }
    ctx.fillStyle = c.foliageLight;
    disc(ctx, m - 0.9 * scale, m - 0.9 * scale, 2.1 * scale);
    return;
  }
  ctx.fillStyle = c.foliageDark;
  disc(ctx, m, m, 4.2 * scale);
  ctx.fillStyle = c.foliage;
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
    disc(ctx, m + Math.cos(a) * 1.8 * scale, m + Math.sin(a) * 1.8 * scale, 1.9 * scale);
  }
  ctx.fillStyle = c.foliageLight;
  disc(ctx, m, m, 1.6 * scale);
  if (plant === 'flowers') {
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

  switch (variant) {
    case 'splash': {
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
      return;
    }
    case 'drinking': {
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
      return;
    }
    case 'wall': {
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
      return;
    }
    case 'dry': {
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
      return;
    }
    default: {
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
  }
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
  const yOff = hasAwning ? 1.1 : 0;

  switch (style) {
    case 'stands':
      // Inverted-U stand + cute tiny bicycle wheels.
      ctx.beginPath();
      ctx.moveTo(5.6, 13.6 + yOff);
      ctx.lineTo(5.6, 9.2 + yOff);
      ctx.arc(m, 9.2 + yOff, 4.4, Math.PI, 0);
      ctx.lineTo(14.4, 13.6 + yOff);
      ctx.stroke();
      ctx.lineWidth = 1.1;
      ring(ctx, 7.6, 12.2 + yOff, 1.7);
      ring(ctx, 12.4, 12.2 + yOff, 1.7);
      break;
    case 'wall_loops':
      // Wavy wheel-holder loops.
      ctx.beginPath();
      ctx.moveTo(4.6, 12.8 + yOff);
      ctx.quadraticCurveTo(6.4, 6.2 + yOff, 8.2, 12.8 + yOff);
      ctx.quadraticCurveTo(10.0, 6.2 + yOff, 11.8, 12.8 + yOff);
      ctx.quadraticCurveTo(13.6, 6.2 + yOff, 15.4, 12.8 + yOff);
      ctx.stroke();
      break;
    case 'shed':
      // Peaked canopy + mini bike wheels underneath.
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
      break;
    case 'lockers':
      roundRect(ctx, 4.6, 5.6, 10.8, 8.8, 1.3);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(m, 5.6);
      ctx.lineTo(m, 14.4);
      ctx.stroke();
      disc(ctx, 8.2, 10.0, 0.8);
      disc(ctx, 11.8, 10.0, 0.8);
      break;
    case 'building':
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
      break;
    case 'two_tier':
      ctx.lineWidth = 1.15;
      for (const y of [7.6 + yOff, 12.6 + yOff]) {
        ctx.beginPath();
        ctx.moveTo(4.8, y + 1.5);
        ctx.lineTo(15.2, y + 1.5);
        ctx.stroke();
        ring(ctx, 7.4, y, 1.4);
        ring(ctx, 12.6, y, 1.4);
      }
      break;
    case 'cargo':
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
      break;
  }
}

/** All micro-detail canvas images for the WebGL map, drawn at the map's pixel density. */
export function microDetailImages(theme: Theme, pixelRatio = 2) {
  const image = (size: number, draw: (ctx: CanvasRenderingContext2D) => void) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(size * pixelRatio);
    canvas.height = Math.round(size * pixelRatio);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable.');
    context.scale(pixelRatio, pixelRatio);
    draw(context);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  };

  const images: { id: string; image: ImageData }[] = [];
  for (const kind of manholeKinds) {
    for (const shape of manholeShapes) {
      images.push({ id: manholeImageId(kind, shape), image: image(manholeSize, (ctx) => drawManhole(ctx, kind, shape, theme)) });
    }
  }
  for (const material of planterMaterials) {
    for (const plant of planterPlants) {
      for (const shape of planterShapes) {
        images.push({ id: planterImageId(material, plant, shape), image: image(planterSize, (ctx) => drawPlanter(ctx, material, plant, shape, theme)) });
      }
    }
  }
  for (const plant of ['flowers', 'tree'] as const) {
    images.push({ id: planterSprigImageId(plant), image: image(planterSize, (ctx) => drawPlanterSprig(ctx, plant, theme)) });
  }
  for (const variant of fountainVariants) {
    images.push({ id: fountainImageId(variant, false), image: image(fountainSize, (ctx) => drawFountain(ctx, variant, false, theme)) });
    if (theme === 'dark' && variant !== 'dry') {
      images.push({ id: fountainImageId(variant, true), image: image(fountainSize, (ctx) => drawFountain(ctx, variant, true, theme)) });
    }
  }
  images.push({ id: fountainSprayImageId(false), image: image(fountainSize, (ctx) => drawFountainSpray(ctx, false, theme)) });
  if (theme === 'dark') {
    images.push({ id: fountainSprayImageId(true), image: image(fountainSize, (ctx) => drawFountainSpray(ctx, true, theme)) });
  }
  for (const style of bikeStyles) {
    images.push({ id: bikeParkingImageId(style, false), image: image(bikeParkingSize, (ctx) => drawBikeParking(ctx, style, false, theme)) });
    if (coverableBikeStyles.includes(style)) {
      images.push({ id: bikeParkingImageId(style, true), image: image(bikeParkingSize, (ctx) => drawBikeParking(ctx, style, true, theme)) });
    }
  }
  return { pixelRatio, images };
}
