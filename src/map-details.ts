// Traffic lights, parking lots, parking aisles and public restrooms, which the Protomaps basemap leaves out.
// scripts/prepare-map-details.mjs builds them from OpenStreetMap, in grid cells and as one regional file.
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import type { Theme } from './map-palette';
import { asset } from './region';
import { roadWidth } from './map-detail';

export const mapDetailsSource = 'map-details';
export const mapDetailsFile = 'map-details.geojson';
export const trafficSignalImage = 'wayline-traffic-signal';
export const parkingHatchImage = 'wayline-parking-hatch';
export const restroomImage = 'wayline-restroom';

// MapLibre zoom levels. Google shows these one step later on its 256 px tile scale.
// Google draws lots and aisles from its zoom 17 (MapLibre 16), and none at 16, so they fade in over the half step
// before. Traffic lights and restrooms wait until its zoom 18 (MapLibre 17), when single streets fill the screen.
export const mapDetailZoom = {
  parking: 15.5,
  parkingAisle: 15.5,
  trafficSignal: 17,
  restroom: 17,
};
/** The web map fetches the details once the view gets close to the first zoom that shows them. */
export const mapDetailsFetchZoom = mapDetailZoom.parking - 1;

export function mapDetailColors(theme: Theme) {
  return theme === 'dark' ? {
    parking: '#242a32', hatch: 'rgba(255, 255, 255, 0.035)', aisle: '#353c46',
    signalCase: '#f1f3f4', signalBody: '#3c4043', restroom: '#7d8a99',
  } : {
    // Sampled from Google Maps: a white lot with faint grey stripes that stop short of its edge, and blue-grey aisles.
    parking: '#ffffff', hatch: '#eff1f4', aisle: '#dbe0e8',
    signalCase: '#ffffff', signalBody: '#3c4043',
    // The services colour that Wayline's own restroom pins use.
    restroom: '#5f6b78',
  };
}

const signalLights = ['#ea4335', '#fbbc04', '#34a853'];
export const trafficSignalSize = { width: 7, height: 15 };
export const parkingHatchSize = 6;
export const restroomSize = 15;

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

/** The plain band along a lot's edge, in CSS pixels; half of it lies inside the lot. */
export const parkingEdgeStops = [[15.5, 2], [17, 4], [18, 7], [20, 24]] as const;
const parkingEdgeWidth: ExpressionSpecification = ['interpolate', ['exponential', 1.6], ['zoom'], ...parkingEdgeStops.flat()];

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
    // A plain band in the lot's own colour along its edge, so the stripes stop short of it, as on Google Maps.
    {
      id: 'parking_edge', type: 'line', source: mapDetailsSource, minzoom: mapDetailZoom.parking, filter: kind('parking'),
      layout: { 'line-join': 'round' },
      paint: { 'line-color': colors.parking, 'line-width': parkingEdgeWidth, 'line-opacity': fade },
    },
  ];
}

/** Aisles are soft lines with no casing or name, as wide as service roads, drawn over the basemap's own service road. */
export function parkingAisleLayer(theme: Theme): LayerSpecification {
  return {
    id: 'parking_aisles', type: 'line', source: mapDetailsSource, minzoom: mapDetailZoom.parkingAisle, filter: kind('parking_aisle'),
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': mapDetailColors(theme).aisle,
      'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], ...roadWidth.service.flat()],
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

/** A small round restroom sign, which labels make room for, as with traffic lights. */
export function restroomLayer(): LayerSpecification {
  return {
    id: 'restrooms', type: 'symbol', source: mapDetailsSource, minzoom: mapDetailZoom.restroom, filter: kind('toilets'),
    layout: {
      'icon-image': restroomImage,
      'icon-size': ['interpolate', ['linear'], ['zoom'], mapDetailZoom.restroom, 0.9, 19, 1.1],
      'icon-padding': 2,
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

/** Draws one tile of the lot hatching in CSS pixels: a faint diagonal stripe, a fifth of the tile wide, that joins up with its neighbours. */
export function drawParkingHatch(context: Drawing, theme: Theme) {
  const size = parkingHatchSize;
  context.strokeStyle = mapDetailColors(theme).hatch;
  context.lineWidth = 1.2;
  context.lineCap = 'square';
  for (const offset of [-size, 0, size]) {
    context.beginPath();
    context.moveTo(offset, size);
    context.lineTo(offset + size, 0);
    context.stroke();
  }
}

/**
 * Draws the restroom sign in CSS pixels: a round badge with a white edge and two figures, a woman and a man, as on
 * public restroom signs. Drawn here, not copied from any map's icon.
 */
export function drawRestroom(context: Drawing, theme: Theme) {
  const size = restroomSize;
  const middle = size / 2;
  context.fillStyle = '#ffffff';
  context.beginPath();
  context.arc(middle, middle, middle, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = mapDetailColors(theme).restroom;
  context.beginPath();
  context.arc(middle, middle, middle - 1, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#ffffff';
  for (const x of [middle - 2.6, middle + 2.6]) {
    context.beginPath();
    context.arc(x, 4.4, 1.15, 0, Math.PI * 2);
    context.fill();
  }
  // The woman: a dress, wider at the hem.
  context.beginPath();
  context.moveTo(middle - 3.6, 6.3);
  context.lineTo(middle - 1.6, 6.3);
  context.lineTo(middle - 0.9, 10.2);
  context.lineTo(middle - 4.3, 10.2);
  context.closePath();
  context.fill();
  // The man: a straight body.
  roundedRect(context, middle + 1.6, 6.3, 2, 4.8, 0.6);
  context.fill();
}

/** The signal, hatching and restroom sign as images for the WebGL map, drawn at the map's pixel density. */
export function mapDetailImages(theme: Theme, pixelRatio = 2) {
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
      { id: restroomImage, image: image(restroomSize, restroomSize, (context) => drawRestroom(context, theme)) },
    ],
  };
}
