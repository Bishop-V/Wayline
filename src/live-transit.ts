import type { FeatureCollection, Point } from 'geojson';
import type { MapView } from './map-renderer';

type Feed = FeatureCollection<Point, { route: string; observed: number }> & { timestamp: number };
const empty: FeatureCollection<Point> = { type: 'FeatureCollection', features: [] };

export function setupLiveTransit(map: MapView) {
  const button = document.querySelector<HTMLButtonElement>('#toggle-live')!;
  const panel = document.querySelector<HTMLElement>('#live-legend')!;
  const label = panel.querySelector<HTMLElement>('span')!;
  const url = new URL('api/vehicles', new URL(import.meta.env.BASE_URL, document.baseURI));
  let active = false;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;

  async function load() {
    if (!active || document.hidden) return;
    clearTimeout(refresh);
    request?.abort();
    const controller = new AbortController();
    request = controller;
    let nextRefresh = 20000;
    try {
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw new Error('Live vehicles are unavailable on this host.');
      const data = await response.json() as Feed;
      if (controller.signal.aborted) return;
      const now = Date.now() / 1000;
      const age = Math.max(0, Math.round(now - data.timestamp));
      if (!Number.isFinite(age) || now - data.timestamp >= 90) throw new Error('Live vehicle data has expired.');
      const features = data.features.filter((item) => now - item.properties.observed < 90);
      const oldest = features.reduce((value, vehicle) => Math.min(value, vehicle.properties.observed), data.timestamp);
      nextRefresh = Math.min(nextRefresh, Math.max(1000, (oldest + 90 - now) * 1000));
      map.setVehicles({ type: 'FeatureCollection', features });
      label.textContent = features.length
        ? features.length + (features.length === 1 ? ' live vehicle' : ' live vehicles') + ' · ' + age + 's ago'
        : 'No vehicles in the latest report.';
    } catch (error) {
      if (controller.signal.aborted) return;
      map.setVehicles(empty);
      label.textContent = error instanceof Error ? error.message : 'Live vehicles are unavailable.';
    } finally {
      if (active && !controller.signal.aborted) refresh = setTimeout(() => { void load(); }, nextRefresh);
    }
  }

  button.addEventListener('click', () => {
    active = !active;
    panel.hidden = !active;
    button.setAttribute('aria-pressed', String(active));
    if (active) {
      label.textContent = 'Loading vehicles…';
      void load();
    } else {
      request?.abort();
      clearTimeout(refresh);
      map.setVehicles(empty);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && active) void load();
  });
}
