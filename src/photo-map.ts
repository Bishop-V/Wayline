import { Map as MapLibreMap } from 'maplibre-gl';
import type { StyleSpecification } from 'maplibre-gl';
import { mapStyle } from './map-style';
import type { Theme } from './map-style';
import type { Point } from './places';
import { ensurePmtilesProtocol } from './pmtiles-protocol';
import { onlineBasemap } from './region';

const previewSize = 112;
const previewTimeoutMs = 8000;

/** A stripped-down basemap style for the photo viewer's location inset. */
export function photoMapStyle(theme: Theme): StyleSpecification {
  const full = mapStyle(theme, { webPins: false, lazyDetails: true });
  return {
    ...full,
    sources: { basemap: full.sources.basemap },
    layers: full.layers.filter((layer) => layer.type === 'background' || ('source' in layer && layer.source === 'basemap')),
  };
}

export async function drawPhotoMap(canvas: HTMLCanvasElement, [lon, lat]: Point, theme: Theme): Promise<boolean> {
  const context = canvas.getContext('2d');
  if (!context || typeof document === 'undefined') return false;
  ensurePmtilesProtocol();
  const container = document.createElement('div');
  container.style.cssText = `position:fixed;left:-9999px;top:0;width:${previewSize}px;height:${previewSize}px;pointer-events:none;visibility:hidden;`;
  document.body.append(container);
  const density = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = canvas.height = Math.round(previewSize * density);
  let map: MapLibreMap | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    map = new MapLibreMap({
      container,
      style: photoMapStyle(theme),
      center: [lon, lat],
      zoom: 14,
      maxZoom: 19,
      interactive: false,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      renderWorldCopies: onlineBasemap?.wrap ?? false,
      pixelRatio: density,
      fadeDuration: 0,
      validateStyle: false,
      refreshExpiredTiles: false,
    });
    const instance = map;
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      timer = setTimeout(() => finish(false), previewTimeoutMs);
      instance.once('idle', () => {
        instance.once('render', () => {
          try {
            context.drawImage(instance.getCanvas(), 0, 0, canvas.width, canvas.height);
            finish(true);
          } catch {
            finish(false);
          }
        });
        instance.triggerRepaint();
      });
      instance.on('error', (event) => {
        if (event.error?.message && /webgl/i.test(event.error.message)) finish(false);
      });
    });
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    map?.remove();
    container.remove();
  }
}
