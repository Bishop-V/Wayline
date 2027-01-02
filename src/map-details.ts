// Traffic lights, parking lots, parking aisles and public restrooms, which the Protomaps basemap leaves out.
// scripts/prepare-map-details.mjs builds them from OpenStreetMap, in grid cells and as one regional file.
import { drawFacility, facilityBadges, facilityBadgeSize, facilityImage } from './facility-icons';
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import type { Theme } from './map-palette';
import { asset } from './region';
import { closeColorZooms, laneCap, roadWidth, widthGrowth } from './map-detail';
import { mapPalette } from './map-palette';
import { cellLoader } from './map-cells';
import { streetTilesZoom } from './street-tiles';

export const mapDetailsSource = 'map-details';
export const mapDetailsFile = 'map-details.geojson';
export const trafficSignalImage = 'wayline-traffic-signal';
export const parkingHatchImage = 'wayline-parking-hatch';
export const restroomImage = 'wayline-restroom';
export const onewayArrowImage = 'wayline-oneway-arrow';
// Close up, an outdoor restroom wears the same badge as one inside a building.
const restroomBadge = (badge: 'restroom' | 'men' | 'women') => facilityImage(badge);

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
export const onewayArrowSize = 19;

const kind = (value: string): ExpressionSpecification => ['==', ['get', 'detail'], value];

/**
 * The traffic lights and parking around a view (west, south, east, north). Servers that prepared
 * grid cells (map-details/cells.json) serve any city the extract covers; older ones, and offline
 * packs, have the regional map-details.geojson. `key` changes only when the loaded set changes.
 */
export const mapDetailsAround = cellLoader<{ detail: string }>({
  directory: 'map-details', regionalFile: mapDetailsFile, maxCells: 36, firstPointCells: true,
});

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

/**
 * Aisles are soft lines with no casing or name, as wide as service roads, drawn over the basemap's own service road.
 * With `closeTiles` only that shows close in, where both have one colour: they lie a little apart.
 */
export function parkingAisleLayer(theme: Theme, closeTiles = false): LayerSpecification {
  return {
    ...(closeTiles ? { maxzoom: streetTilesZoom } : {}),
    id: 'parking_aisles', type: 'line', source: mapDetailsSource, minzoom: mapDetailZoom.parkingAisle, filter: kind('parking_aisle'),
    layout: { 'line-cap': laneCap, 'line-join': 'round' },
    paint: {
      // Close in they turn the streets' colour, as the service roads they lead off do.
      'line-color': ['interpolate', ['linear'], ['zoom'],
        closeColorZooms[0], mapDetailColors(theme).aisle, closeColorZooms[1], mapPalette(theme).streetClose],
      'line-width': ['interpolate', widthGrowth, ['zoom'], ...roadWidth.service.flat()],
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
export function restroomLayer(badges = true): LayerSpecification {
  return {
    id: 'restrooms', type: 'symbol', source: mapDetailsSource, minzoom: mapDetailZoom.restroom, filter: kind('toilets'),
    layout: {
      // Zoomed further out a small sign; close in, who it is for. The native apps only have the small sign.
      'icon-image': !badges ? restroomImage : ['step', ['zoom'], restroomImage, 18, ['case',
        ['all', ['==', ['get', 'male'], true], ['!=', ['get', 'female'], true]], restroomBadge('men'),
        ['all', ['==', ['get', 'female'], true], ['!=', ['get', 'male'], true]], restroomBadge('women'),
        restroomBadge('restroom')]],
      'icon-size': ['interpolate', ['linear'], ['zoom'], mapDetailZoom.restroom, 0.9, 19, 1.1],
      'icon-padding': 2,
    },
  };
}

const iconBasemapLayers = new Set(['traffic_signals', 'restrooms']);

/** Whether a symbol layer carries a visible basemap label or icon that place pins should not draw over. */
export function isBasemapLabelLayer(layer: { id: string; layout?: Record<string, unknown> }): boolean {
  if (layer.id.includes('_clear_')) return false;
  return Boolean(layer.layout?.['text-field'] || iconBasemapLayers.has(layer.id));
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
/** The arrow on a one-way street or parking aisle: darker than the ground in light, paler in dark. It points up, and
 * the style turns it along the road. */
export function drawOnewayArrow(context: Drawing, theme: Theme) {
  const middle = onewayArrowSize / 2;
  context.fillStyle = theme === 'dark' ? '#c3cfdf' : '#52627a';
  context.beginPath();
  context.moveTo(middle, 2);
  context.lineTo(middle + 4.5, 8);
  context.lineTo(middle + 1.25, 8);
  context.lineTo(middle + 1.25, 17);
  context.lineTo(middle - 1.25, 17);
  context.lineTo(middle - 1.25, 8);
  context.lineTo(middle - 4.5, 8);
  context.closePath();
  context.fill();
}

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
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas 2D is unavailable.');
  const image = (width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) => {
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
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
      { id: onewayArrowImage, image: image(onewayArrowSize, onewayArrowSize, (context) => drawOnewayArrow(context, theme)) },
      ...facilityBadges.map((badge) => ({
        id: facilityImage(badge), image: image(facilityBadgeSize, facilityBadgeSize, (context) => drawFacility(context, badge, theme)),
      })),
    ],
  };
}
