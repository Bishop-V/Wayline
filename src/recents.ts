// Recently viewed places, cities and regions down the side bar, as on Google Maps' left rail.
// They stay in this browser only, like saved places and recent searches.
import './recents.css';
import type { Place, PlacePhoto } from './places';
import { samePlace } from './places';
import { byId, element, icon } from './ui';

const storageKey = 'wayline:recent-places';
const railLimit = 8;
const keepLimit = 30;
type Recent = { place: Place; photo?: string; viewed: number };

const areaKinds = new Set(['country', 'region', 'state', 'province', 'county', 'macroregion', 'aboriginal_lands']);
const townKinds = new Set(['locality', 'city', 'town', 'village', 'hamlet', 'neighbourhood', 'suburb', 'borough', 'macrohood', 'quarter']);
function glyph(place: Place) {
  if (areaKinds.has(place.kind)) return 'earth';
  if (townKinds.has(place.kind)) return 'building-2';
  return 'map-pin';
}

function read(): Recent[] {
  try {
    const list = JSON.parse(localStorage.getItem(storageKey) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((entry): entry is Recent =>
      !!entry && typeof entry.place?.name === 'string' && Array.isArray(entry.place?.point)) : [];
  } catch { return []; }
}
function write(list: Recent[]) {
  try { localStorage.setItem(storageKey, JSON.stringify(list)); } catch { /* storage full or private browsing */ }
}

/** Only https pictures from the photo sources Wayline already uses go in the side bar. */
function thumbnail(photos: PlacePhoto[]) {
  const url = photos[0]?.url;
  try { return url && new URL(url).protocol === 'https:' ? url : undefined; } catch { return; }
}

function picture(recent: Recent, className: string) {
  const frame = element('span', className);
  if (recent.photo) {
    const image = element('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.src = recent.photo;
    // A picture that no longer loads falls back to the place's icon.
    image.addEventListener('error', () => image.replaceWith(icon(glyph(recent.place))), { once: true });
    frame.append(image);
  } else frame.append(icon(glyph(recent.place)));
  return frame;
}

export function setupRecents(open: (place: Place) => void) {
  let recents = read();
  const rail = byId('sidebar-recent-list');
  const panel = byId('recents-panel');
  const list = byId('recents-list');
  const clear = byId<HTMLButtonElement>('recents-clear');
  const status = byId('recents-empty');

  function choose(recent: Recent) {
    if (panel.matches(':popover-open')) panel.hidePopover();
    open(recent.place);
  }

  function render() {
    rail.replaceChildren(...recents.slice(0, railLimit).map((recent) => {
      const button = element('button', 'sidebar-recent');
      button.type = 'button';
      button.setAttribute('aria-label', recent.place.name);
      button.dataset.tooltip = recent.place.name;
      button.append(picture(recent, 'sidebar-recent-picture'), element('span', 'sidebar-recent-name', recent.place.name));
      button.addEventListener('click', () => choose(recent));
      return button;
    }));
    rail.hidden = !recents.length;
    list.replaceChildren(...recents.map((recent) => {
      const row = element('li', 'recents-row');
      const button = element('button', 'recents-open');
      button.type = 'button';
      const text = element('span', 'recents-text');
      text.append(element('strong', '', recent.place.name));
      const detail = recent.place.address ?? recent.place.area;
      if (detail) text.append(element('small', '', detail));
      button.append(picture(recent, 'recents-picture'), text);
      button.addEventListener('click', () => choose(recent));
      const remove = element('button', 'icon-button recents-remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + recent.place.name + ' from recents');
      remove.dataset.tooltip = 'Remove';
      remove.append(icon('x'));
      remove.addEventListener('click', () => {
        recents = recents.filter((other) => other !== recent);
        write(recents);
        render();
        list.querySelector<HTMLButtonElement>('.recents-open')?.focus();
      });
      row.append(button, remove);
      return row;
    }));
    clear.hidden = !recents.length;
    status.hidden = !!recents.length;
  }

  clear.addEventListener('click', () => {
    recents = [];
    write(recents);
    render();
  });
  render();

  return {
    /** Puts a place at the top of the side bar once its page has opened. Dropped pins and plain coordinates aren't kept. */
    remember(place: Place, photos: PlacePhoto[] = []) {
      if (place.id.startsWith('pin:') || place.kind === 'Coordinates') return;
      const previous = recents.find((recent) => samePlace(recent.place, place));
      const entry: Recent = { place, photo: thumbnail(photos) ?? previous?.photo, viewed: Date.now() };
      recents = [entry, ...recents.filter((recent) => recent !== previous)].slice(0, keepLimit);
      write(recents);
      render();
    },
  };
}
