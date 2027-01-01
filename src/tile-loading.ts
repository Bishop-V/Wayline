import type { Map as MapLibreMap } from 'maplibre-gl';

type StatusMap = Pick<MapLibreMap, 'areTilesLoaded' | 'on' | 'once'>;

type LoadingState = {
  initialReady: boolean;
  showing: boolean;
  failed: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

const basemapErrorText = 'Basemap unavailable. Run the data setup and use a host with byte-range support.';

function isBasemapFailure(event: { sourceId?: string; error?: { message?: string } }, ignored: ReadonlySet<string>): boolean {
  if (event.sourceId && ignored.has(event.sourceId)) return false;
  if (event.sourceId === 'basemap') return true;
  return /pmtiles|magic number|206|range.*request/i.test(event.error?.message ?? '');
}

function clearPendingTimer(state: LoadingState) {
  if (state.timer === undefined) return;
  clearTimeout(state.timer);
  state.timer = undefined;
}

function canShowLoading(map: StatusMap, state: LoadingState): boolean {
  if (!state.initialReady || state.failed) return false;
  if (state.showing || state.timer !== undefined) return false;
  return !map.areTilesLoaded();
}

function showDelayedLoading(map: StatusMap, state: LoadingState, showStatus: (text: string) => void, delayMs: number) {
  if (!canShowLoading(map, state)) return;
  state.timer = setTimeout(() => {
    state.timer = undefined;
    if (state.failed || map.areTilesLoaded()) return;
    state.showing = true;
    showStatus('Loading map…');
  }, delayMs);
}

function clearLoadingCue(state: LoadingState, showStatus: (text: string) => void) {
  clearPendingTimer(state);
  if (!state.showing) return;
  state.showing = false;
  if (!state.failed) showStatus('');
}

function hasRecovered(event: { sourceDataType?: string; tile?: { state?: string } }): boolean {
  return event.sourceDataType === 'metadata' || event.tile?.state === 'loaded';
}

function onSourceLoaded(
  map: StatusMap, state: LoadingState, showStatus: (text: string) => void,
  event: { sourceId?: string; sourceDataType?: string; tile?: { state?: string } },
) {
  if (event.sourceId !== 'basemap') return;
  if (state.failed && hasRecovered(event)) {
    state.failed = false;
    showStatus('');
  }
  if (map.areTilesLoaded()) clearLoadingCue(state, showStatus);
}

/**
 * Manages basemap failure messages and shows a delayed loading cue when remote basemap tiles take
 * longer than `delayMs` after a jump or zoom, clearing once tiles settle.
 */
export function watchBasemapStatus(
  map: StatusMap,
  showStatus: (text: string) => void,
  ignoredSources: readonly string[] = [],
  delayMs = 350,
) {
  const ignored = new Set(ignoredSources);
  const state: LoadingState = { initialReady: false, showing: false, failed: false };
  const schedule = () => showDelayedLoading(map, state, showStatus, delayMs);

  map.once('idle', () => {
    state.initialReady = true;
    if (!state.failed) showStatus('');
  });
  map.on('error', (event) => {
    if (!isBasemapFailure(event as { sourceId?: string; error?: { message?: string } }, ignored)) return;
    clearPendingTimer(state);
    state.showing = false;
    state.failed = true;
    showStatus(basemapErrorText);
  });
  map.on('dataloading', (event) => { if ('sourceId' in event && event.sourceId === 'basemap') schedule(); });
  map.on('moveend', schedule);
  map.on('sourcedata', (event) => onSourceLoaded(map, state, showStatus, event));
  map.on('idle', () => clearLoadingCue(state, showStatus));
  map.once('remove', () => clearPendingTimer(state));
}
