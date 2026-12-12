// Traffic lights, parking lots and parking aisles, which the Protomaps basemap leaves out.
// scripts/prepare-map-details.mjs builds them from OpenStreetMap, in grid cells and as one regional file.
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import type { Theme } from './map-palette';
import { asset } from './region';

export const mapDetailsSource = 'map-details';
export const mapDetailsFile = 'map-details.geojson';
export const trafficSignalImage = 'wayline-traffic-signal';
export const parkingHatchImage = 'wayline-parking-hatch';

// MapLibre zoom levels. Google shows these one step later on its 256 px tile scale.
// Google draws lots, aisles and traffic lights from its zoom 17 (MapLibre 16), and none at 16, so they fade
// in over the half step before.
export const mapDetailZoom = {
  parking: 15.5,
  parkingAisle: 15.5,
  trafficSignal: 16,
};
/** The web map fetches the details once the view gets close to the first zoom that shows them. */
export const mapDetailsFetchZoom = mapDetailZoom.parking - 1;

export function mapDetailColors(theme: Theme) {
  return theme === 'dark' ? {
    parking: '#242a32', hatch: 'rgba(255, 255, 255, 0.05)', parkingEdge: '#2f3640', aisle: '#38404b',
    signalCase: '#f1f3f4', signalBody: '#3c4043',
  } : {
    // Sampled from Google Maps: a near-white lot with soft grey stripes, a faint edge and blue-grey aisles.
    parking: '#fdfdfe', hatch: '#eaecf0', parkingEdge: '#e2e5ea', aisle: '#dbe0e8',
    signalCase: '#ffffff', signalBody: '#3c4043',
  };
}

const signalLights = ['#ea4335', '#fbbc04', '#34a853'];
export const trafficSignalSize = { width: 7, height: 15 };
export const parkingHatchSize = 6;

const kind = (value: string): ExpressionSpecification => ['==', ['get', 'detail'], value];

type DetailFeature = Feature<Geometry, { detail: string }>;
type DetailCollection = FeatureCollection<Geometry, { detail: string }>;
const readDetails = (file: string) => fetch(asset(file)).then(async (response) => {
  if (!response.ok) throw new Error('Map details are unavailable');
  return (await response.json() as DetailCollection).features;
});
let grid: Promise<{ size: number; cells: Set<string> } | undefined> | undefined;
let regional: Promise<DetailFeature[]> | undefined;
const cells = new Map<string, Promise<DetailFeature[]>>();
/** More cells than this means the view is too far out to show details anyway. */
const maxCells = 36;

function regionalDetails() {
  regional ??= readDetails(mapDetailsFile).catch(() => []);
  return regional;
}

/**
 * The traffic lights and parking around a view (west, south, east, north). Servers that prepared
 * grid cells (map-details/cells.json) serve any city the extract covers; older ones, and offline
 * packs, have the regional map-details.geojson. `key` changes only when the loaded set changes.
 */
export async function mapDetailsAround([west, south, east, north]: readonly [number, number, number, number]) {
  grid ??= fetch(asset('map-details/cells.json'))
    .then(async (response) => {
      if (!response.ok) return undefined;
      const manifest = await response.json() as { size: number; cells: string[] };
      return { size: manifest.size, cells: new Set(manifest.cells) };
    })
    .catch(() => undefined);
  const index = await grid;
  if (!index) return { key: 'regional', features: await regionalDetails() };
  // A feature belongs to the cell of its first point, so look one cell further west and south.
  const [left, bottom] = [Math.floor(west / index.size) - 1, Math.floor(south / index.size) - 1];
  const [right, top] = [Math.floor(east / index.size), Math.floor(north / index.size)];
  if ((right - left + 1) * (top - bottom + 1) > maxCells) return { key: '', features: [] };
  const wanted: string[] = [];
  for (let x = left; x <= right; x++) for (let y = bottom; y <= top; y++) if (index.cells.has(x + '_' + y)) wanted.push(x + '_' + y);
  try {
    const loaded = await Promise.all(wanted.map((cell) => {
      let request = cells.get(cell);
      if (!request) {
        request = readDetails('map-details/' + cell + '.json');
        request.catch(() => cells.delete(cell));
        cells.set(cell, request);
      }
      return request;
    }));
    // Keep a few screens' worth of cells in memory.
    for (const cell of cells.keys()) if (cells.size > maxCells * 2 && !wanted.includes(cell)) cells.delete(cell);
    return { key: wanted.join(','), features: loaded.flat() };
  } catch {
    return { key: 'regional', features: await regionalDetails() };
  }
}

/** `data` is a URL for the native apps; the web map starts empty and loads the file as the view nears street level. */
export function mapDetailsSourceSpec(data: GeoJSONSourceSpecification['data'] = asset(mapDetailsFile)): GeoJSONSourceSpecification {
  return { type: 'geojson', data, buffer: 32, tolerance: 0.25 };
}

/** Lots sit on the land under buildings and roads. */
export function parkingLayers(theme: Theme): LayerSpecification[] {
  const colors = mapDetailColors(theme);
  const fade: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], mapDetailZoom.parking, 0, mapDetailZoom.parking + 0.5, 1];
  return [
    {
      id: 'parking', type: 'fill', source: mapDetailsSource, minzoom: mapDetailZoom.parking, filter: kind('parking'),
      paint: { 'fill-color': colors.parking, 'fill-opacity': fade },
    },
    {
      id: 'parking_hatch', type: 'fill', source: mapDetailsSource, minzoom: mapDetailZoom.parking, filter: kind('parking'),
      paint: { 'fill-pattern': parkingHatchImage, 'fill-opacity': fade },
    },
    {
      id: 'parking_outline', type: 'line', source: mapDetailsSource, minzoom: mapDetailZoom.parking, filter: kind('parking'),
      paint: { 'line-color': colors.parkingEdge, 'line-width': 0.75, 'line-opacity': fade },
    },
  ];
}

/** Aisles are wide, soft lines with no casing or name, drawn over the basemap's thin service road. */
export function parkingAisleLayer(theme: Theme): LayerSpecification {
  return {
    id: 'parking_aisles', type: 'line', source: mapDetailsSource, minzoom: mapDetailZoom.parkingAisle, filter: kind('parking_aisle'),
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': mapDetailColors(theme).aisle,
      'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], mapDetailZoom.parkingAisle, 3, 16, 4, 17, 6, 18, 9.5, 20, 22],
      'line-opacity': ['interpolate', ['linear'], ['zoom'], mapDetailZoom.parkingAisle, 0, mapDetailZoom.parkingAisle + 0.5, 1],
    },
  };
}

/** One small signal for each signalled junction. Labels make room for it rather than covering it. */
export function trafficSignalLayer(): LayerSpecification {
  return {
    id: 'traffic_signals', type: 'symbol', source: mapDetailsSource, minzoom: mapDetailZoom.trafficSignal, filter: kind('traffic_signals'),
    layout: {
      'icon-image': trafficSignalImage,
      'icon-size': ['interpolate', ['linear'], ['zoom'], mapDetailZoom.trafficSignal, 0.85, 18, 1.1],
      'icon-allow-overlap': true,
      'icon-padding': 1,
    },
  };
}

type Drawing = Pick<CanvasRenderingContext2D,
  'beginPath' | 'moveTo' | 'lineTo' | 'arc' | 'arcTo' | 'closePath' | 'fill' | 'stroke' | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap'>;

function roundedRect(context: Drawing, x: number, y: number, width: number, height: number, radius: number) {
  context.beginPath();
  context.moveTo(x + radius, y);
  context.arcTo(x + width, y, x + width, y + height, radius);
  context.arcTo(x + width, y + height, x, y + height, radius);
  context.arcTo(x, y + height, x, y, radius);
  context.arcTo(x, y, x + width, y, radius);
  context.closePath();
}

/** Draws the signal in CSS pixels: a dark housing with red, yellow and green lights and a light edge. */
export function drawTrafficSignal(context: Drawing, theme: Theme) {
  const colors = mapDetailColors(theme);
  const { width, height } = trafficSignalSize;
  context.fillStyle = colors.signalCase;
  roundedRect(context, 0.25, 0.25, width - 0.5, height - 0.5, (width - 0.5) / 2);
  context.fill();
  context.fillStyle = colors.signalBody;
  roundedRect(context, 1.25, 1.25, width - 2.5, height - 2.5, (width - 2.5) / 2);
  context.fill();
  signalLights.forEach((color, index) => {
    context.fillStyle = color;
    context.beginPath();
    context.arc(width / 2, 4 + index * 3.5, 1.3, 0, Math.PI * 2);
    context.fill();
  });
}

/** Draws one tile of the lot hatching in CSS pixels: a soft diagonal stripe, a third of the tile wide, that joins up with its neighbours. */
export function drawParkingHatch(context: Drawing, theme: Theme) {
  const size = parkingHatchSize;
  context.strokeStyle = mapDetailColors(theme).hatch;
  context.lineWidth = 1.6;
  context.lineCap = 'square';
  for (const offset of [-size, 0, size]) {
    context.beginPath();
    context.moveTo(offset, size);
    context.lineTo(offset + size, 0);
    context.stroke();
  }
}

/** The signal and hatching as images for the WebGL map, drawn at twice their CSS size. */
export function mapDetailImages(theme: Theme) {
  const pixelRatio = 2;
  const image = (width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable.');
    context.scale(pixelRatio, pixelRatio);
    draw(context);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  };
  return {
    pixelRatio,
    images: [
      { id: trafficSignalImage, image: image(trafficSignalSize.width, trafficSignalSize.height, (context) => drawTrafficSignal(context, theme)) },
      { id: parkingHatchImage, image: image(parkingHatchSize, parkingHatchSize, (context) => drawParkingHatch(context, theme)) },
    ],
  };
}
