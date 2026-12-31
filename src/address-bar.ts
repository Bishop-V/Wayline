/**
 * The address bar follows what's on screen, as in Google Maps: the open panel, then the map position (see
 * address.ts). Opening another place, search, directions or list adds a history entry, so Back and Forward step
 * through them; moving the map or changing something inside the same panel only rewrites the current entry.
 */
import { addressHash, panelKey, parseAccountAddress, parseAddress } from './address';
import type { AddressCamera, AddressPanel } from './address';

type AddressBarHost = {
  /** The panel on screen now. */
  panel(): AddressPanel;
  /** The part of the map on screen, once there is a map. */
  viewport(): AddressCamera | undefined;
  /** Whether a place, a search or directions are still loading. */
  loading(): boolean;
  /** Opens a panel. With `fly`, the map goes to it too, because the address holds no map position. */
  show(panel: AddressPanel, fly: boolean): Promise<void>;
  moveMap(camera: AddressCamera): void;
  openEditor(): void;
};

const syncDelay = 150;

// Compared unescaped, since a browser may show the same address with different escapes.
const safeDecode = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
const isShown = (hash: string) => safeDecode(location.hash) === safeDecode('#' + hash);

export const editorInAddress = () => new URLSearchParams(location.hash.slice(1)).has('edit');
export const accountInAddress = () => parseAccountAddress(location.hash) !== undefined;
export const cameraDiffers = (a: AddressCamera, b: AddressCamera) =>
  Math.abs(a.zoom - b.zoom) > 0.01 || Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) > 1e-4;

export function createAddressBar(host: AddressBarHost) {
  // While the page opens, or Back or Forward is putting a view back, changes rewrite the current entry instead of
  // adding new ones. The person's next press or key ends that.
  let settling = true;
  let restores = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  for (const type of ['pointerdown', 'keydown'] as const) {
    document.addEventListener(type, () => { settling = false; }, { capture: true });
  }

  function sync() {
    if (restores || editorInAddress() || accountInAddress()) return;
    // Wait for what is still loading, so the address never shows the gap before it.
    if (host.loading()) {
      schedule();
      return;
    }
    const panel = host.panel();
    const hash = addressHash(panel, host.viewport());
    if (isShown(hash)) return;
    const url = location.pathname + location.search + '#' + hash;
    if (settling || panelKey(parseAddress(location.hash).panel) === panelKey(panel)) history.replaceState(history.state, '', url);
    else history.pushState(null, '', url);
  }

  /** Brings the address up to date shortly, once a run of changes is over. */
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(sync, syncDelay);
  }

  // Directions keep one key while open, so a different trip typed into the bar is compared in full.
  const isOtherTrip = (wanted: AddressPanel, showing: AddressPanel) => wanted.kind === 'directions' && Boolean(wanted.route)
    && (showing.kind !== 'directions' || showing.route !== wanted.route);

  /** Back and Forward, or an address typed into the bar: put that panel and map position back. */
  async function restore() {
    if (editorInAddress()) {
      host.openEditor();
      return;
    }
    if (accountInAddress()) return;
    // Back from the account settings, the map is still where it was.
    const viewport = host.viewport();
    if (viewport && isShown(addressHash(host.panel(), viewport))) return;
    const { panel, camera } = parseAddress(location.hash);
    settling = true;
    restores++;
    try {
      const showing = host.panel();
      if (isOtherTrip(panel, showing) || panelKey(panel) !== panelKey(showing)) await host.show(panel, !camera);
      if (camera) host.moveMap(camera);
    } finally {
      restores--;
      schedule();
    }
  }

  return { schedule, restore };
}
