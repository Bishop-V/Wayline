import type { Map as MapLibreMap } from 'maplibre-gl';

type TileWatchMap = Pick<MapLibreMap, 'areTilesLoaded' | 'on' | 'once'>;

/**
 * Shows a delayed loading cue when remote basemap tiles take longer than `delayMs` after a jump or zoom,
 * and clears it once tiles settle. Fast pans never flash the status pill.
 */
export function watchTileLoading(
  map: TileWatchMap,
  showStatus: (text: string) => void,
  isFailed: () => boolean,
  delayMs = 350,
) {
  let initialReady = false;
  let showing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearTimer() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  }

  function finish() {
    clearTimer();
    if (!showing) return;
    showing = false;
    if (!isFailed()) showStatus('');
  }

  function schedule() {
    if (!initialReady || showing || timer !== undefined || isFailed() || map.areTilesLoaded()) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (isFailed() || map.areTilesLoaded()) return;
      showing = true;
      showStatus('Loading map…');
    }, delayMs);
  }

  map.once('idle', () => { initialReady = true; });
  map.on('dataloading', (event) => { if ('sourceId' in event && event.sourceId === 'basemap') schedule(); });
  map.on('moveend', schedule);
  map.on('sourcedata', ({ sourceId }) => { if (sourceId === 'basemap' && map.areTilesLoaded()) finish(); });
  map.on('idle', finish);
  map.once('remove', clearTimer);
}
