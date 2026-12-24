// The Offline maps item in the menu. The panel behind it loads when it is first opened.
import type { Point } from './places';
import { thisSite, thisSiteMeta, useSavedAnswers } from './server-api';

/** Where src/offline-store.ts notes what is on this device. */
export const recordCache = 'wayline-offline:' + thisSite().pathname + ':records';

/** What the areas on this device can answer when the server can't be reached: src/offline-answers.ts. */
const answeredPaths = new Set(['search', 'search/suggest', 'places', 'places/{id}', 'areas/{id}'].map((path) => '/api/wayline/v1/' + path));

export function setupOfflineMenu(
  dialog: HTMLDialogElement, opener: HTMLButtonElement, { open, center }: { open: (show: () => void) => void; center: () => Point },
) {
  if (!('serviceWorker' in navigator) || !('caches' in window) || !crypto.subtle) return;
  useSavedAnswers(async (question, signal) => {
    if (!answeredPaths.has(question.path) || !await caches.has(recordCache)) return;
    return (await import('./offline-places')).savedAnswer(question, signal);
  });
  let panel: Promise<() => void> | undefined;
  opener.addEventListener('click', () => open(() => {
    dialog.showModal();
    panel ??= import('./offline').then(({ offlinePanel }) => offlinePanel(center));
    panel.then((show) => show(), () => { panel = undefined; });
  }));
  // Shown where the server offers areas, and to anyone who has one, so it can always be removed.
  void thisSiteMeta().then(({ modules }) => { if (modules.includes('packs')) opener.hidden = false; }).catch(() => {});
  void caches.has(recordCache).then(async (saved) => {
    if (!saved) return;
    opener.hidden = false;
    await (await import('./offline-store')).refreshSavedApp();
  }).catch(() => {});
}
