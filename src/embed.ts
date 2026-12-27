import './embed.css';

import { areaByReference, areaForPlace, isNameOnly } from './areas';
import { fullMapUrlFromEmbedUrl, mapHash, parseMapHash } from './embed-code';
import type { MapPlaceHover, MapView } from './map-renderer';
import { zoomButtonState } from './map-detail';
import type { Theme } from './map-style';
import { readLinkedStop } from './address';
import { findPlaceByReference, parseCoordinates, pin, placeFromLinkedStop } from './places';
import type { Place, Point } from './places';
import { onMap, showMapStatus } from './region';
import { showNoMap } from './no-map';
import { deviceTimeZone, resolveTimeZoneAt, zonedDateFormat } from './region-time';
import type { RouteOptions, RouteTiming } from './motis';
import { parseRouteLink } from './route-link';
import type { LinkStop, RouteLink } from './route-link';
import { planRoute } from './routing';
import type { StartView } from './start-view';
import { byId, initializeIcons } from './ui';

initializeIcons();

const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const currentTheme = (): Theme => (systemTheme.matches ? 'dark' : 'light');
const titleEl = byId('embed-title');
const subtitleEl = byId('embed-subtitle');
const fullLink = byId<HTMLAnchorElement>('embed-open-full');

let mapView: MapView | undefined;
let requestCounter = 0;
let routeController: AbortController | undefined;
let trackingViewLink = false;

async function resolveRouteTiming(timing: RouteLink['timing'], origin: Point): Promise<RouteTiming> {
  if (!timing) return { kind: 'now' };
  const desired = Date.parse(timing.at + ':00Z');
  if (!Number.isFinite(desired)) return { kind: 'now' };
  const zone = (await resolveTimeZoneAt(origin)) ?? deviceTimeZone();
  const format = zonedDateFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }, zone);
  let instant = desired;
  for (let attempt = 0; attempt < 3; attempt++) {
    const local = format.format(instant).replace(' ', 'T');
    if (local === timing.at) return { kind: timing.kind, time: new Date(instant).toISOString() };
    instant += desired - Date.parse(local + ':00Z');
  }
  return { kind: 'now' };
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  mapView?.setTheme(theme);
}

systemTheme.addEventListener('change', () => applyTheme(currentTheme()));
applyTheme(currentTheme());

const noopHover: MapPlaceHover = {
  show() {},
  leave() {},
  row() {},
  locality() {},
  hide() {},
};

function setSummary(title: string, subtitle?: string) {
  titleEl.textContent = title || 'Wayline';
  subtitleEl.textContent = subtitle ?? '';
  subtitleEl.hidden = !subtitle;
}

function updateFullMapLink(hash = location.hash) {
  fullLink.href = fullMapUrlFromEmbedUrl(location.href.split('#')[0] + (hash ? '#' + hash.replace(/^#/, '') : ''));
}

function formatPointLabel([lon, lat]: Point) {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

async function resolveStop(stop: Exclude<LinkStop, { here: true }>): Promise<Place> {
  const match = stop.reference
    ? await findPlaceByReference(stop.reference).catch(() => undefined)
      ?? await areaByReference(stop.reference).catch(() => undefined)
    : undefined;
  if (match && onMap(match.point)) return match;
  return pin(stop.point, stop.name);
}

async function applyHash() {
  const map = mapView;
  if (!map) return;
  const request = ++requestCounter;
  routeController?.abort();
  routeController = undefined;
  trackingViewLink = false;
  updateFullMapLink();

  const routeLink = parseRouteLink(location.hash);
  if (routeLink) {
    setSummary('Directions', 'Loading route…');
    if (routeLink.stops.some((stop) => stop.here)) {
      const fixedStops = routeLink.stops.filter((stop): stop is Exclude<LinkStop, { here: true }> => !stop.here);
      const places = await Promise.all(fixedStops.map((stop) => resolveStop(stop)));
      if (request !== requestCounter) return;
      const last = places.at(-1);
      if (last && onMap(last.point)) {
        map.mark(last.point, false, last.id.startsWith('pin:') ? undefined : last);
        map.jumpTo?.(last.point, 14);
        setSummary(`Directions to ${last.name}`, 'Open in Wayline to route from your location');
      } else {
        setSummary('Directions', 'Open in Wayline to start');
      }
      return;
    }

    const places = await Promise.all(
      routeLink.stops.map((stop) => resolveStop(stop as Exclude<LinkStop, { here: true }>)),
    );
    if (request !== requestCounter) return;
    const from = places[0];
    const to = places.at(-1)!;
    const modeLabels = { WALK: 'Walk', BIKE: 'Bike', TRANSIT: 'Transit', CAR: 'Drive' } as const;
    setSummary(`${from.name} → ${to.name}`, modeLabels[routeLink.mode]);
    const controller = new AbortController();
    routeController = controller;
    try {
      const timing = await resolveRouteTiming(routeLink.timing, from.point);
      if (request !== requestCounter || controller.signal.aborted) return;
      const journeys = await planRoute(
        places,
        routeLink.mode,
        timing,
        controller.signal,
        {
          transitServices: [],
          avoid: routeLink.avoid,
          preference: (routeLink.preference ?? 'recommended') as RouteOptions['preference'],
        },
      );
      if (request !== requestCounter || controller.signal.aborted) return;
      const journey = journeys[0];
      if (journey) {
        map.setRoute(journey);
        const minutes = Math.max(1, Math.round(journey.duration / 60));
        setSummary(`${from.name} → ${to.name}`, `${modeLabels[routeLink.mode]} · ${minutes} min`);
        return;
      }
    } catch {
      if (request !== requestCounter || controller.signal.aborted) return;
    }
    map.fitPoints(places.map((place) => place.point), () => {});
    return;
  }

  const params = new URLSearchParams(location.hash.slice(1));
  const reference = params.get('place');
  const linked = parseCoordinates(params.get('pin') ?? '');
  const stop = reference ? undefined : readLinkedStop(params);
  const fallback = stop && linked ? placeFromLinkedStop(stop, linked.point) : linked;
  if (reference || fallback) {
    setSummary(fallback?.name ?? 'Loading place…');
    const match = reference
      ? await findPlaceByReference(reference).catch(() => undefined) ?? await areaByReference(reference).catch(() => undefined)
      : undefined;
    if (request !== requestCounter) return;
    const place = match && onMap(match.point) ? match : fallback;
    if (place && onMap(place.point)) {
      const isAddressPin = place.id.startsWith('pin:') && place.name === 'Dropped pin';
      const title = isAddressPin ? formatPointLabel(place.point) : place.name;
      setSummary(title, isAddressPin ? undefined : place.address || place.area);
      const area = isNameOnly(place) ? await areaForPlace(place) : undefined;
      if (request !== requestCounter) return;
      if (area) {
        map.showArea(area, true);
        map.selectTitle(place);
      } else {
        map.mark(place.point, true, place.id.startsWith('pin:') ? undefined : place);
        if (isNameOnly(place)) map.selectTitle(place);
      }
      return;
    }
  }

  trackingViewLink = true;
  const view = parseMapHash(location.hash);
  if (view && onMap(view.center)) {
    map.clearMark();
    map.setRoute(undefined);
    map.jumpTo?.(view.center, view.zoom);
  }
  setSummary('Wayline');
}

function initialStartView(): StartView | undefined {
  const mapViewHash = parseMapHash(location.hash);
  if (mapViewHash && onMap(mapViewHash.center)) return mapViewHash;
  const params = new URLSearchParams(location.hash.slice(1));
  const fallback = parseCoordinates(params.get('pin') ?? '');
  if (fallback && onMap(fallback.point)) return { center: fallback.point, zoom: 15.5 };
  const route = parseRouteLink(location.hash);
  const firstPoint = route?.stops.find((stop): stop is Exclude<LinkStop, { here: true }> => !stop.here)?.point;
  if (firstPoint && onMap(firstPoint)) return { center: firstPoint, zoom: 13 };
  return undefined;
}

async function boot() {
  const start = initialStartView();
  const onClick = (point: Point, place?: Place) => {
    if (!place) return;
    const isAddressPin = place.id.startsWith('pin:') && place.name === 'Dropped pin';
    setSummary(isAddressPin ? formatPointLabel(place.point) : place.name, place.address || place.area);
  };
  try {
    const { createMap } = await import('./map-view');
    mapView = createMap(currentTheme(), onClick, noopHover, start);
  } catch (error) {
    console.warn('Wayline could not start the map.', error);
    showNoMap(byId('map'));
    showMapStatus('');
    return;
  }

  const zoomInButton = byId<HTMLButtonElement>('embed-zoom-in');
  const zoomOutButton = byId<HTMLButtonElement>('embed-zoom-out');
  const syncZoomButtons = () => {
    const bounds = mapView?.zoomBounds?.();
    if (!mapView || !bounds) return;
    const { canZoomIn, canZoomOut } = zoomButtonState(mapView.browseViewport().zoom, bounds);
    zoomInButton.disabled = !canZoomIn;
    zoomOutButton.disabled = !canZoomOut;
  };
  zoomInButton.addEventListener('click', () => mapView?.zoomIn());
  zoomOutButton.addEventListener('click', () => mapView?.zoomOut());
  syncZoomButtons();
  mapView.onMoveEnd(() => {
    syncZoomButtons();
    if (!trackingViewLink || !mapView) return;
    const { center, zoom } = mapView.browseViewport();
    updateFullMapLink('#' + mapHash(center, zoom));
  });
  mapView.whenReady(() => {
    showMapStatus('');
    void applyHash();
    syncZoomButtons();
    window.addEventListener('hashchange', () => { void applyHash(); });
  });
}

void boot();
