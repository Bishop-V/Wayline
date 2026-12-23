// The Offline maps panel: the areas this site's server offers, and what is on this device.
import {
  availablePacks, downloadSize, fetchManifest, installedPacks, installPack, OfflineError, removePack, sameFiles,
} from './offline-store';
import type { PackManifest, PackSummary } from './offline-store';
import type { Point } from './places';
import { byId, element } from './ui';

/** A row in the panel. */
type Area = { id: string; name: string; bounds: number[]; size: number; saved: boolean; updateSize?: number };

/** A size people can compare with the space they have: 850 KB, 4.2 MB, 120 MB, 1.3 GB. */
export function fileSize(bytes: number) {
  const units = ['KB', 'MB', 'GB'];
  let value = Math.max(bytes, 1000) / 1000;
  while (value >= 999.5 && units.length > 1) {
    value /= 1000;
    units.shift();
  }
  return (value < 9.95 && units[0] !== 'KB' ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)) + ' ' + units[0];
}

/** The areas to list: the ones around the middle of the map first, then by name. */
export function listAreas(
  offered: readonly PackSummary[], saved: readonly PackManifest[], updates: ReadonlyMap<string, number>, [lon, lat]: Point,
): Area[] {
  const areas = new Map<string, Area>();
  for (const { id, name, bounds, size_bytes: size } of [...offered, ...saved]) {
    if (areas.has(id)) continue;
    areas.set(id, { id, name, bounds, size, saved: saved.some((pack) => pack.id === id), updateSize: updates.get(id) });
  }
  const away = ({ bounds: [west, south, east, north] }: Area) => (lon >= west && lon <= east && lat >= south && lat <= north ? 0 : 1);
  return [...areas.values()].sort((a, b) => away(a) - away(b) || a.name.localeCompare(b.name));
}

/** Sets the panel up, and gives the function that fills it in each time it opens. */
export function offlinePanel(center: () => Point) {
  const list = byId('offline-list');
  const status = byId('offline-status');
  let offered: PackSummary[] = [];
  const updates = new Map<string, number>();
  let job: { id: string; stop: AbortController; text: string } | undefined;

  function button(text: string, name: string, className: string, click: () => void) {
    const control = element('button', className, text);
    control.type = 'button';
    control.setAttribute('aria-label', text + ' ' + name);
    control.addEventListener('click', click);
    return control;
  }

  async function show() {
    const areas = listAreas(offered, await installedPacks(), updates, center());
    const focused = document.activeElement?.closest<HTMLElement>('#offline-list li')?.dataset.id;
    list.replaceChildren(...areas.map((area) => {
      const row = element('li');
      row.dataset.id = area.id;
      const text = element('div', '', area.name);
      const busy = job?.id === area.id;
      const note = busy ? job!.text
        : area.updateSize !== undefined ? 'Update available, ' + fileSize(area.updateSize)
          : area.saved ? 'Downloaded, ' + fileSize(area.size) : fileSize(area.size);
      text.append(element('small', '', note));
      row.append(text);
      if (busy) row.append(button('Cancel', area.name, 'text-button', () => job?.stop.abort()));
      else {
        if (area.saved) row.append(button('Remove', area.name, 'text-button', () => { void remove(area); }));
        if (!area.saved) row.append(button('Download', area.name, 'text-button', () => { void install(area); }));
        else if (area.updateSize !== undefined) row.append(button('Update', area.name, 'text-button', () => { void install(area); }));
        for (const control of row.querySelectorAll('button')) control.disabled = !!job;
      }
      return row;
    }));
    if (focused) list.querySelector<HTMLElement>(`li[data-id="${CSS.escape(focused)}"] button:enabled:last-of-type`)?.focus();
  }

  /** What an installed area would download to match the server's version, for the ones that differ. */
  async function findUpdates() {
    updates.clear();
    await Promise.all((await installedPacks()).map(async (pack) => {
      const newer = offered.find(({ id, version }) => id === pack.id && version !== pack.version);
      if (!newer) return;
      const manifest = await fetchManifest(pack.id).catch(() => undefined);
      if (manifest && !sameFiles(manifest, pack)) updates.set(pack.id, await downloadSize(manifest));
    }));
  }

  async function load() {
    status.textContent = '';
    await show();
    try {
      offered = await availablePacks();
      await findUpdates();
      if (!offered.length && !(await installedPacks()).length) status.textContent = 'This site has no areas to download yet.';
    } catch {
      offered = [];
      status.textContent = (await installedPacks()).length
        ? 'You’re offline. The areas above are on this device.'
        : 'The list of areas could not load. Check your connection and try again.';
    }
    await show();
  }

  async function install({ id, name }: Area) {
    const stop = new AbortController();
    job = { id, stop, text: 'Starting…' };
    status.textContent = '';
    await show();
    try {
      await installPack(id, (received, total) => {
        const text = received < total ? `Downloading, ${fileSize(received)} of ${fileSize(total)}` : 'Finishing…';
        if (!job || job.text === text) return;
        job.text = text;
        // Only the words change, so a pointer or the focus on Cancel stays where it is.
        list.querySelector(`li[data-id="${CSS.escape(id)}"] small`)!.textContent = text;
      }, stop.signal);
      updates.delete(id);
      status.textContent = name + ' is ready to use offline.';
    } catch (error) {
      if (!stop.signal.aborted) {
        status.textContent = error instanceof OfflineError ? error.message : name + ' could not be downloaded. Check your connection and try again.';
      }
    } finally {
      job = undefined;
      await show();
    }
  }

  async function remove({ id, name }: Area) {
    try {
      await removePack(id);
      updates.delete(id);
      status.textContent = name + ' was removed from this device.';
    } catch (error) {
      status.textContent = error instanceof OfflineError ? error.message : name + ' could not be removed.';
    }
    await show();
  }

  return () => { void load(); };
}
