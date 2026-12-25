// The Layers button, its quick row, the "Map details" panel and the travel time bar, laid out like Google Maps'.
import './map-layers.css';
import region from '../config/region.json';
import type { MapView } from './map-renderer';
import type { Point } from './places';
import { onlineBasemap } from './region';
import { linesInView, railLinesOnce } from './rail-lines';
import { transitLinesMinZoom } from './map-overlay-style';
import type { FeatureCollection } from 'geojson';
import { byId, element, externalLink, icon } from './ui';
import {
  aqiBands, aqiScaleAt, chooseType, detailChoices, fetchTravelTimeArea, layerSources, quickChoices, readLayerState, satellitePreview, showRegionalTransitLegend, toggleDetail,
} from './map-layers';
import type { AqiScale, LayerChoice, MapDetail, MapLayerState, MapType, TravelMinutes, TravelMode } from './map-layers';

const storageKey = 'wayline:map-layers';
type Transit = { lightRail?: { network?: string; label?: string; lines?: Record<string, string> }; credit?: string };
const transit = (region as { transit?: Transit }).transit;
/** Softer shades for the colour names a region's rail lines use; any other CSS colour name works as it is. */
const lineShades: Record<string, string> = { red: '#ba2f50', blue: '#255b9f', green: '#2e8b57', yellow: '#d4a017', orange: '#e07b24', purple: '#784c78' };

export type TravelOrigin = { point: Point; label: string };
export type MapLayersOptions = {
  map: () => MapView | undefined;
  /** Where travel time is measured from: the selected place or dropped pin, else your location. */
  origin: () => TravelOrigin | undefined;
  startMeasuring: () => void;
  stopMeasuring: () => void;
};

function readStored(): unknown {
  try { return JSON.parse(localStorage.getItem(storageKey) ?? 'null'); } catch { return null; }
}
function store(state: MapLayerState) {
  try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* private browsing */ }
}

function tile(label: string, glyph: string, kind: string, onClick: () => void) {
  const button = element('button', 'layer-tile');
  button.type = 'button';
  button.dataset.layer = kind;
  const picture = element('span', 'layer-tile-picture');
  picture.append(icon(glyph));
  button.append(picture, element('span', 'layer-tile-label', label));
  button.addEventListener('click', onClick);
  return button;
}

export function setupMapLayers(options: MapLayersOptions) {
  let state = readLayerState(readStored());
  const control = byId('map-layers-control');
  const toggle = byId<HTMLButtonElement>('map-type-toggle');
  const quick = byId('map-layer-quick');
  const panel = byId('map-details-panel');
  const notes = byId('map-details-notes');
  const transitOptions = byId('map-transit-options');
  const globe = byId<HTMLInputElement>('map-globe');
  const labels = byId<HTMLInputElement>('map-labels');
  const trainLegend = byId('train-legend');
  const airLegend = byId('air-quality-legend');
  const coarse = matchMedia('(pointer: coarse)');
  let airLegendScale: AqiScale | undefined;

  const detailTiles = new Map<MapDetail, HTMLButtonElement[]>();
  function detailTile(choice: LayerChoice, compact = false) {
    const button = tile(choice.label, choice.icon, choice.id, () => {
      if (!choice.available) { showNote(choice.why ?? choice.label + ' is not available here.'); return; }
      update(toggleDetail(state, choice.id));
    });
    if (compact) button.classList.add('layer-tile-compact');
    if (!choice.available) {
      button.setAttribute('aria-disabled', 'true');
      button.title = choice.why ?? '';
    }
    detailTiles.set(choice.id, [...detailTiles.get(choice.id) ?? [], button]);
    return button;
  }
  byId('map-details-grid').replaceChildren(...detailChoices.map((choice) => detailTile(choice)));
  const more = tile('More', 'layers', 'more', () => openPanel());
  more.classList.add('layer-tile-compact');
  quick.replaceChildren(...quickChoices.map((id) => detailTile(detailChoices.find((choice) => choice.id === id)!, true)), more);

  // Map tools: travel time and measure, as in Google's panel.
  const travelTile = tile('Travel time', 'timer', 'travel-time', () => {
    if (travel.active) stopTravelTime(); else startTravelTime();
    syncTools();
  });
  const measureTile = tile('Measure', 'ruler', 'measure', () => {
    const measuring = !byId('measure-panel').hidden;
    if (measuring) options.stopMeasuring();
    else { stopTravelTime(); closePanel(false); options.startMeasuring(); }
    syncTools();
  });
  byId('map-tools-grid').replaceChildren(travelTile, measureTile);
  new MutationObserver(syncTools).observe(byId('measure-panel'), { attributes: true, attributeFilter: ['hidden'] });

  const typeTiles: Record<MapType, HTMLButtonElement> = {
    default: tile('Default', 'map-pin', 'default', () => update(chooseType(state, 'default'))),
    satellite: tile('Satellite', 'satellite', 'satellite', () => update(chooseType(state, 'satellite'))),
  };
  for (const button of Object.values(typeTiles)) button.setAttribute('role', 'radio');
  if (!layerSources.satellite) typeTiles.satellite.setAttribute('aria-disabled', 'true');
  byId('map-type-grid').replaceChildren(typeTiles.default, typeTiles.satellite);

  // Globe view needs a basemap that covers the world; a single-city archive stays flat.
  globe.disabled = !onlineBasemap?.wrap;
  globe.closest('label')!.title = globe.disabled ? 'Globe view needs the worldwide basemap.' : '';
  globe.addEventListener('change', () => update({ ...state, globe: globe.checked }));
  labels.addEventListener('change', () => update({ ...state, labels: labels.checked }));

  toggle.addEventListener('click', () => {
    // On a touch screen there is no hover to show the quick row, so the button opens the whole panel.
    if (coarse.matches) { openPanel(); return; }
    if (!layerSources.satellite) { openPanel(); return; }
    update(chooseType(state, state.type === 'satellite' ? 'default' : 'satellite'));
  });

  // The quick row shows while the pointer is over the button or the row, with a short grace period, as on Google.
  let hideTimer: number | undefined;
  const showQuick = () => { window.clearTimeout(hideTimer); if (panel.hidden) control.dataset.open = 'true'; };
  const hideQuick = () => { hideTimer = window.setTimeout(() => { delete control.dataset.open; }, 300); };
  control.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') showQuick(); });
  control.addEventListener('pointerleave', hideQuick);
  control.addEventListener('focusin', showQuick);
  control.addEventListener('focusout', (event) => { if (!control.contains(event.relatedTarget as Node)) hideQuick(); });

  function openPanel() {
    delete control.dataset.open;
    panel.hidden = false;
    control.hidden = true;
    panel.querySelector<HTMLButtonElement>('.layer-tile')?.focus({ preventScroll: true });
  }
  function closePanel(restoreFocus = true) {
    if (panel.hidden) return;
    panel.hidden = true;
    control.hidden = false;
    if (restoreFocus) toggle.focus({ preventScroll: true });
  }
  byId('map-details-close').addEventListener('click', () => closePanel());
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePanel(); }
  });
  document.addEventListener('pointerdown', (event) => {
    const target = event.target as Node;
    if (!panel.hidden && !panel.contains(target) && !control.contains(target)) closePanel(false);
  }, true);

  let noteTimer: number | undefined;
  function showNote(text: string) {
    window.clearTimeout(noteTimer);
    const note = element('p', 'map-details-note', text);
    notes.replaceChildren(note);
    noteTimer = window.setTimeout(() => notes.replaceChildren(), 6000);
  }

  let railLines: FeatureCollection | undefined;
  function renderTrainLegend() {
    const lines = transit?.lightRail?.lines;
    const map = options.map();
    // The box names the region's lines, so it waits for them to be on screen: wherever the map is, Transit
    // may be on, and a server that states no coverage counts every place as covered.
    if (state.transit && lines && !railLines) {
      void railLinesOnce().then((loaded) => {
        railLines = loaded;
        renderTrainLegend();
      }).catch(() => undefined);
    }
    const view = map?.browseViewport();
    const inView = Boolean(lines && railLines && view && view.zoom >= transitLinesMinZoom
      && linesInView(railLines, Object.keys(lines), view.mapBounds));
    trainLegend.hidden = !showRegionalTransitLegend(state.transit, Boolean(lines), inView);
    if (trainLegend.hidden || trainLegend.childElementCount) return;
    trainLegend.setAttribute('aria-label', transit?.lightRail?.label ?? 'Rail lines');
    const named = Object.values(lines!).map((color) => {
      const entry = element('span');
      const swatch = element('b');
      swatch.style.background = lineShades[color] ?? color;
      entry.append(swatch, ' ' + color[0].toUpperCase() + color.slice(1) + ' Line');
      return entry;
    });
    trainLegend.append(...named);
    if (transit?.credit) trainLegend.append(element('small', '', transit.credit));
  }
  let airLegendRequest = 0;
  function renderAirLegend() {
    if (!state.airQuality || !layerSources.airQuality) {
      airLegend.hidden = true;
      return;
    }
    const map = options.map();
    const request = ++airLegendRequest;
    // The legend waits for the scale, so it never shows the wrong one while the country borders load.
    void (map ? aqiScaleAt(map.center()) : Promise.resolve<AqiScale>('us')).then((scale) => {
      if (request !== airLegendRequest || !state.airQuality) return;
      drawAirLegend(scale);
      airLegend.hidden = false;
    });
  }
  function drawAirLegend(scale: AqiScale) {
    if (scale === airLegendScale || !layerSources.airQuality) return;
    airLegendScale = scale;
    airLegend.replaceChildren(element('strong', '', `Air quality (${scale === 'european' ? 'European' : 'US'} AQI)`));
    let minimum = 0;
    for (const band of aqiBands[scale]) {
      const entry = element('span');
      const swatch = element('b');
      swatch.style.background = band.color;
      const range = Number.isFinite(band.max) ? `${minimum}–${band.max}` : `${minimum}+`;
      entry.append(swatch, ` ${band.label} (${range})`);
      airLegend.append(entry);
      minimum = band.max + 1;
    }
    airLegend.append(externalLink('Open-Meteo · CAMS', layerSources.airQuality.creditUrl));
  }

  function sync() {
    for (const [id, buttons] of detailTiles) {
      for (const button of buttons) button.setAttribute('aria-pressed', String(state[id]));
    }
    for (const [type, button] of Object.entries(typeTiles)) button.setAttribute('aria-checked', String(state.type === type));
    // The button shows the other map type, which a click switches to.
    const next: MapType = state.type === 'satellite' ? 'default' : 'satellite';
    toggle.dataset.shows = next;
    // Starts with the words on the button, so voice control finds it by them.
    toggle.setAttribute('aria-label', coarse.matches ? 'Layers' : next === 'satellite' ? 'Layers: show satellite map' : 'Map: show default map');
    toggle.querySelector('.map-layers-name span')!.textContent = state.type === 'satellite' ? 'Map' : 'Layers';
    refreshPreview();
    labels.checked = state.labels;
    labels.disabled = state.type !== 'satellite';
    globe.checked = state.globe && !globe.disabled;
    transitOptions.hidden = !state.transit;
    if (!state.transit) {
      const liveToggle = byId<HTMLButtonElement>('toggle-live');
      if (liveToggle.getAttribute('aria-pressed') === 'true') liveToggle.click();
    }
    renderTrainLegend();
    renderAirLegend();
    document.documentElement.dataset.mapType = state.type;
  }
  function refreshPreview() {
    const map = options.map();
    const preview = toggle.dataset.shows === 'satellite' && map ? satellitePreview(map.center(), map.browseViewport().zoom) : undefined;
    toggle.style.backgroundImage = preview ? `linear-gradient(transparent 20%, #152523e6 88%), url("${preview}")` : '';
  }

  function apply() {
    const map = options.map();
    map?.setMapLayers?.({ ...state, globe: state.globe && !globe.disabled });
    // Transit also shows the region's own rail line shapes where the server prepared them.
    map?.showTrains(state.transit && !!transit?.lightRail);
  }
  function update(next: MapLayerState) {
    state = next;
    store(state);
    sync();
    apply();
  }

  // Travel time, from Valhalla's isochrone service.
  const travel = { active: false, mode: 'WALK' as TravelMode, minutes: 30 as TravelMinutes, request: undefined as AbortController | undefined, from: undefined as Point | undefined };
  const travelBar = byId('travel-time-bar');
  const travelStatus = byId('travel-time-status');
  const travelSwitch = byId<HTMLInputElement>('travel-time-switch');
  const minutes = byId<HTMLSelectElement>('travel-minutes');
  const modeButtons = [...travelBar.querySelectorAll<HTMLButtonElement>('[data-travel-mode]')];
  // The dropped pin's card sits above the bar, however many lines the bar's status takes.
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      byId('app').style.setProperty('--travel-time-room', travelBar.hidden ? '0px' : `${travelBar.offsetHeight + 8}px`);
    }).observe(travelBar);
  }
  function startTravelTime() {
    options.stopMeasuring();
    travel.active = true;
    travelBar.hidden = false;
    travelSwitch.checked = true;
    closePanel(false);
    void drawTravelTime();
  }
  function stopTravelTime() {
    if (!travel.active) return;
    travel.active = false;
    travel.request?.abort();
    travel.from = undefined;
    travelBar.hidden = true;
    options.map()?.setTravelTime?.();
    syncTools();
  }
  async function drawTravelTime() {
    if (!travel.active) return;
    const origin = options.origin();
    const map = options.map();
    if (!map) return;
    if (!origin) {
      travel.request?.abort();
      travel.from = undefined;
      map.setTravelTime?.();
      travelStatus.textContent = 'Choose a place on the map to see how far you can go from it';
      return;
    }
    travel.from = origin.point;
    travel.request?.abort();
    const controller = new AbortController();
    travel.request = controller;
    const verb = travel.mode === 'WALK' ? 'walking' : 'driving';
    travelStatus.textContent = `Finding ${verb} time around ${origin.label}…`;
    try {
      const area = await fetchTravelTimeArea(origin.point, travel.mode, travel.minutes, controller.signal);
      if (controller.signal.aborted) return;
      map.setTravelTime?.(area);
      travelStatus.textContent = `Showing ${verb} time around ${origin.label}`;
    } catch (error) {
      if (controller.signal.aborted) return;
      map.setTravelTime?.();
      travelStatus.textContent = (error as Error).message === 'outside'
        ? 'The routing server has no roads around ' + origin.label + ' yet.'
        : 'Travel time needs the routing server (Valhalla), which isn’t answering.';
    }
  }
  minutes.addEventListener('change', () => { travel.minutes = Number(minutes.value) as TravelMinutes; void drawTravelTime(); });
  for (const button of modeButtons) {
    button.addEventListener('click', () => {
      travel.mode = button.dataset.travelMode as TravelMode;
      for (const other of modeButtons) other.setAttribute('aria-pressed', String(other === button));
      void drawTravelTime();
    });
  }
  travelSwitch.addEventListener('change', () => { if (!travelSwitch.checked) stopTravelTime(); });

  function syncTools() {
    travelTile.setAttribute('aria-pressed', String(travel.active));
    measureTile.setAttribute('aria-pressed', String(!byId('measure-panel').hidden));
  }

  sync();
  syncTools();
  return {
    /** Call once the map exists, and whenever it is replaced. */
    attach() { apply(); refreshPreview(); renderTrainLegend(); },
    /** The view moved or the selection changed: refresh the button's picture and follow a new travel time origin. */
    moved() {
      refreshPreview();
      renderTrainLegend();
      renderAirLegend();
      const origin = options.origin()?.point;
      const same = origin && travel.from && origin[0] === travel.from[0] && origin[1] === travel.from[1];
      if (travel.active && !same && (origin || travel.from)) void drawTravelTime();
    },
    closePanel,
    /** Switches between Satellite and Default map when satellite imagery is configured. */
    toggleSatellite() {
      if (!layerSources.satellite) return;
      update(chooseType(state, state.type === 'satellite' ? 'default' : 'satellite'));
    },
    /** Toggles an available map detail layer (e.g. transit, biking, terrain). */
    toggleLayer(detail: MapDetail) {
      const choice = detailChoices.find((item) => item.id === detail);
      if (!choice?.available) return;
      update(toggleDetail(state, detail));
    },
  };
}
