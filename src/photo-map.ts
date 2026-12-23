import MapPoint from '@mapbox/point-geometry';
import { Static, labelRules, paintRules } from 'protomaps-leaflet';
import region from '../config/region.json';
import { mapPalette } from './map-style';
import type { Theme } from './map-style';
import type { Point } from './places';
import { basemapArchive } from './region';
import { visitorLanguage } from './language';

const previews = new Map<Theme, Static>();
const previewSize = 112;

export async function drawPhotoMap(canvas: HTMLCanvasElement, [lon, lat]: Point, theme: Theme) {
  const context = canvas.getContext('2d');
  if (!context) return false;
  let renderer = previews.get(theme);
  if (!renderer) {
    const palette = mapPalette(theme);
    renderer = new Static({
      url: basemapArchive,
      maxDataZoom: region.maxZoom,
      backgroundColor: palette.background,
      paintRules: paintRules(palette),
      labelRules: labelRules(palette, visitorLanguage()),
    });
    previews.set(theme, renderer);
  }
  const density = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = canvas.height = Math.round(previewSize * density);
  context.scale(canvas.width / previewSize, canvas.height / previewSize);
  await renderer.drawContext(context, previewSize, previewSize, new MapPoint(lon, lat), 15);
  return true;
}
