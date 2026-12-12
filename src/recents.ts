// Recently viewed places, cities and regions down the side bar, as on Google Maps' left rail.
// Searches for a kind of place, such as "ATM", are kept in the full list too, as Google Maps keeps them.
// They stay in this browser only, like saved places and recent searches.
import './recents.css';
import type { Place, PlacePhoto } from './places';
import { samePlace } from './places';
import { byId, element, icon } from './ui';

const storageKey = 'wayline:recent-places';
const railLimit = 8;
const keepLimit = 30;
type PlaceRecent = { place: Place; photo?: string; viewed: number };
type SearchRecent = { search: { query: string; label?: string }; viewed: number };
type Recent = PlaceRecent | SearchRecent;
const isPlace = (recent: Recent): recent is PlaceRecent => 'place' in recent;
const recentName = (recent: Recent) => isPlace(recent) ? recent.place.name : recent.search.query;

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
    return Array.isArray(list) ? list.filter((entry): entry is Recent => !!entry
      && ((typeof entry.place?.name === 'string' && Array.isArray(entry.place?.point)) || typeof entry.search?.query === 'string')) : [];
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
  if (!isPlace(recent)) frame.append(icon('search'));
  else if (recent.photo) {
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

export function setupRecents(open: (place: Place) => void, search: (query: string) => void) {
  let recents = read();
  const rail = byId('sidebar-recent-list');
  const panel = byId('recents-panel');
  const list = byId('recents-list');
  const clear = byId<HTMLButtonElement>('recents-clear');
  const status = byId('recents-empty');

  function choose(recent: Recent) {
    if (panel.matches(':popover-open')) panel.hidePopover();
    if (isPlace(recent)) open(recent.place);
    else search(recent.search.query);
  }

  function render() {
    const places = recents.filter(isPlace);
    rail.replaceChildren(...places.slice(0, railLimit).map((recent) => {
      const button = element('button', 'sidebar-recent');
      button.type = 'button';
      button.setAttribute('aria-label', recent.place.name);
      button.dataset.tooltip = recent.place.name;
      button.append(picture(recent, 'sidebar-recent-picture'), element('span', 'sidebar-recent-name', recent.place.name));
      button.addEventListener('click', () => choose(recent));
      return button;
    }));
    rail.hidden = !places.length;
    list.replaceChildren(...recents.map((recent) => {
      const row = element('li', 'recents-row');
      const button = element('button', 'recents-open');
      button.type = 'button';
      const text = element('span', 'recents-text');
      text.append(element('strong', '', recentName(recent)));
      const detail = isPlace(recent) ? recent.place.address ?? recent.place.area : recent.search.label;
      if (detail) text.append(element('small', '', detail));
      button.append(picture(recent, 'recents-picture'), text);
      button.addEventListener('click', () => choose(recent));
      const remove = element('button', 'icon-button recents-remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + recentName(recent) + ' from recents');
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
      const previous = recents.find((recent): recent is PlaceRecent => isPlace(recent) && samePlace(recent.place, place));
      const entry: Recent = { place, photo: thumbnail(photos) ?? previous?.photo, viewed: Date.now() };
      recents = [entry, ...recents.filter((recent) => recent !== previous)].slice(0, keepLimit);
      write(recents);
      render();
    },
    /** Keeps a search that listed places, such as "ATM", so it can be run again from Recents. */
    rememberSearch(query: string, label?: string) {
      const typed = query.trim();
      if (!typed) return;
      const key = typed.toLowerCase();
      const entry: SearchRecent = { search: { query: typed, ...(label ? { label } : {}) }, viewed: Date.now() };
      recents = [entry, ...recents.filter((recent) => isPlace(recent) || recent.search.query.toLowerCase() !== key)].slice(0, keepLimit);
      write(recents);
      render();
    },
  };
}
