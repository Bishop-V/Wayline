// The "Where I parked" pin on the map. The map draws it as a symbol layer above the place pins, so it takes part in
// label placement: the basemap's names give way to it, and pin-placement.ts keeps Wayline's pins and names off it.
import type { FeatureCollection, Point as GeoJSONPoint } from 'geojson';
import type { GeoJSONSource, Map as MapLibreMap, SymbolLayerSpecification } from 'maplibre-gl';
import type { Theme } from './map-palette';
import { parkingLayerId } from './parking-start';
import type { Point } from './places';

const size = 32;

export function parkingData(point?: Point): FeatureCollection<GeoJSONPoint> {
  return {
    type: 'FeatureCollection',
    features: point ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: point } }] : [],
  };
}

export function parkingLayer(theme: Theme): SymbolLayerSpecification {
  return {
    id: parkingLayerId, type: 'symbol', source: parkingLayerId,
    // Always shown, and never ignored by what is placed after it.
    layout: { 'icon-image': 'wayline-parking-spot-' + theme, 'icon-allow-overlap': true, 'icon-ignore-placement': false },
  };
}

/** A rounded square with a P, in the accent colour of the theme. */
function drawParking(theme: Theme, pixelRatio: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.ceil(size * pixelRatio);
  const context = canvas.getContext('2d')!;
  context.scale(pixelRatio, pixelRatio);
  context.beginPath();
  if (context.roundRect) context.roundRect(2, 2, size - 4, size - 4, 8);
  else context.rect(2, 2, size - 4, size - 4);
  context.fillStyle = theme === 'dark' ? '#77d0dc' : '#007687';
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = theme === 'dark' ? '#191a19' : '#ffffff';
  context.stroke();
  context.fillStyle = theme === 'dark' ? '#10282c' : '#ffffff';
  context.font = 'bold 19px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText('P', size / 2, size / 2 + 1);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

/** Moves the pin, first adding its image, source and layer on top of the current style. */
export function showParkingPin(map: MapLibreMap, theme: Theme, point?: Point) {
  const source = map.getSource<GeoJSONSource>(parkingLayerId);
  if (source) {
    source.setData(parkingData(point));
    return;
  }
  const image = parkingLayer(theme).layout!['icon-image'] as string;
  const pixelRatio = map.getPixelRatio();
  if (!map.hasImage(image)) map.addImage(image, drawParking(theme, pixelRatio), { pixelRatio });
  map.addSource(parkingLayerId, { type: 'geojson', data: parkingData(point) });
  map.addLayer(parkingLayer(theme));
}
