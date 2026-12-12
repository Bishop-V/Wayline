// Recently viewed places, cities and regions: a few down the side bar, as on Google Maps' left rail, and all of
// them in the Recents panel, grouped by day, where places can be picked to copy their links or get directions.
// Searches for a kind of place, such as "ATM", are kept in the panel too, as Google Maps keeps them.
// They stay in this browser only, like saved places and recent searches.
import './recents.css';
import type { Place, PlacePhoto } from './places';
import { samePlace } from './places';
import { byId, element, icon } from './ui';

const storageKey = 'wayline:recent-places';
const railLimit = 8;
const keepLimit = 100;
/** A starting point and nine destinations, the most the directions form takes. */
export const maxRoutePlaces = 10;
type PlaceRecent = { place: Place; photo?: string; viewed: number };
type SearchRecent = { search: { query: string; label?: string }; viewed: number };
export type Recent = PlaceRecent | SearchRecent;
const isPlace = (recent: Recent): recent is PlaceRecent => 'place' in recent;
const recentName = (recent: Recent) => isPlace(recent) ? recent.place.name : recent.search.query;
export type RecentGroup = { label: string; entries: Recent[] };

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

/** Groups places by when they were last opened, by this device's calendar, newest first, as Google's Recents does. */
export function groupRecents(list: Recent[], now = Date.now()): RecentGroup[] {
  const daysBack = (days: number) => {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - days);
    return day.getTime();
  };
  const bounds: [string, number][] = [
    ['Today', daysBack(0)], ['Yesterday', daysBack(1)], ['Last 7 days', daysBack(6)], ['Last 30 days', daysBack(29)], ['Older', -Infinity],
  ];
  const groups = bounds.map(([label]) => ({ label, entries: [] as Recent[] }));
  for (const entry of [...list].sort((a, b) => b.viewed - a.viewed)) {
    groups[bounds.findIndex(([, start]) => entry.viewed >= start)].entries.push(entry);
  }
  return groups.filter((group) => group.entries.length);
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

export type RecentsHooks = {
  /** Opens a place's page. */
  open: (place: Place) => void;
  /** Runs a kept search again. */
  search: (query: string) => void;
  /** Plans directions: one place from where you are, or several in the order given. */
  directions: (places: Place[]) => void;
  /** Copies the places' map links. */
  copyLinks: (places: Place[], trigger: HTMLButtonElement) => void;
  /** The list changed, so pins drawn from it may need redrawing. */
  changed?: () => void;
};

export function setupRecents({ open, search, directions, copyLinks, changed }: RecentsHooks) {
  let recents = read();
  /** Ids of the ticked places, in the order they were ticked, which is the order directions visit them. */
  let picked: string[] = [];
  const rails = [...document.querySelectorAll<HTMLElement>('.sidebar-recent-list')];
  const groups = byId('recents-groups');
  const clear = byId<HTMLButtonElement>('recents-clear');
  const status = byId('recents-empty');
  const actions = byId('recents-actions');
  const copy = byId<HTMLButtonElement>('recents-copy');
  const route = byId<HTMLButtonElement>('recents-directions');
  const selectAll = byId<HTMLButtonElement>('recents-select-all');
  const selectionStatus = byId('recents-selection-status');

  const placeRecents = () => recents.filter(isPlace);
  const pickedPlaces = () => picked.flatMap((id) => placeRecents().find((recent) => recent.place.id === id)?.place ?? []);

  function syncActions() {
    const places = placeRecents();
    picked = picked.filter((id) => places.some((recent) => recent.place.id === id));
    const count = picked.length;
    copy.disabled = !count;
    route.disabled = !count || count > maxRoutePlaces;
    if (count > maxRoutePlaces) route.dataset.tooltip = `Directions take up to ${maxRoutePlaces} places`;
    else delete route.dataset.tooltip;
    selectAll.textContent = count > 0 && count === places.length ? 'Clear selection' : 'Select all';
    actions.hidden = !places.length;
    for (const box of groups.querySelectorAll<HTMLInputElement>('.recents-check input')) {
      box.checked = picked.includes(box.value);
    }
  }
  function announce() {
    const count = picked.length;
    selectionStatus.textContent = count ? `${count} ${count === 1 ? 'place' : 'places'} selected` : 'No places selected';
  }

  function remove(recent: Recent) {
    recents = recents.filter((other) => other !== recent);
    write(recents);
    render();
    (groups.querySelector<HTMLButtonElement>('.recents-open') ?? byId('recents-title')).focus();
  }

  function row(recent: Recent) {
    const item = element('li', 'recents-row');
    const opener = element('button', 'recents-open');
    opener.type = 'button';
    const text = element('span', 'recents-text');
    text.append(element('strong', '', recentName(recent)));
    const detail = isPlace(recent) ? recent.place.address ?? recent.place.area : recent.search.label;
    if (detail) text.append(element('small', '', detail));
    opener.append(picture(recent, 'recents-picture'), text);
    opener.addEventListener('click', () => isPlace(recent) ? open(recent.place) : search(recent.search.query));
    const removal = element('button', 'recents-remove');
    removal.type = 'button';
    removal.setAttribute('aria-label', 'Remove ' + recentName(recent) + ' from recents');
    removal.dataset.tooltip = 'Remove from recents';
    removal.append(icon('x'));
    removal.addEventListener('click', () => remove(recent));
    // A search isn't one place, so it has nothing to copy or route to; an empty space keeps the rows lined up.
    if (!isPlace(recent)) {
      item.append(opener, removal, element('span', 'recents-check'));
      return item;
    }
    const check = element('label', 'recents-check');
    check.dataset.tooltip = 'Select places';
    const box = element('input');
    box.type = 'checkbox';
    box.value = recent.place.id;
    box.setAttribute('aria-label', 'Select ' + recent.place.name);
    box.addEventListener('change', () => {
      picked = picked.filter((id) => id !== box.value);
      if (box.checked) picked.push(box.value);
      syncActions();
      announce();
    });
    check.append(box);
    item.append(opener, removal, check);
    return item;
  }

  function render() {
    const places = placeRecents();
    for (const rail of rails) {
      rail.replaceChildren(...places.slice(0, railLimit).map((recent) => {
        const button = element('button', 'sidebar-recent');
        button.type = 'button';
        button.setAttribute('aria-label', recent.place.name);
        button.dataset.tooltip = recent.place.name;
        button.append(picture(recent, 'sidebar-recent-picture'), element('span', 'sidebar-recent-name', recent.place.name));
        button.addEventListener('click', () => open(recent.place));
        return button;
      }));
      rail.hidden = !places.length;
    }
    groups.replaceChildren(...groupRecents(recents).map((group, index) => {
      const section = element('section', 'recents-group');
      const heading = element('h2', '', `${group.label} (${group.entries.length})`);
      heading.id = 'recents-group-' + index;
      section.setAttribute('aria-labelledby', heading.id);
      const list = element('ul', 'recents-list');
      list.append(...group.entries.map(row));
      section.append(heading, list);
      return section;
    }));
    clear.hidden = !recents.length;
    status.hidden = !!recents.length;
    syncActions();
    changed?.();
  }

  selectAll.addEventListener('click', () => {
    const places = placeRecents();
    picked = picked.length === places.length ? [] : [...picked, ...places.map((recent) => recent.place.id).filter((id) => !picked.includes(id))];
    syncActions();
    announce();
  });
  copy.addEventListener('click', () => {
    const places = pickedPlaces();
    if (places.length) copyLinks(places, copy);
  });
  route.addEventListener('click', () => {
    const places = pickedPlaces();
    if (places.length && places.length <= maxRoutePlaces) directions(places);
  });
  clear.addEventListener('click', () => {
    recents = [];
    picked = [];
    write(recents);
    render();
    byId('recents-title').focus();
  });
  render();

  return {
    /** Puts a place at the top of the side bar once its page has opened. Dropped pins and plain coordinates aren't kept. */
    remember(place: Place, photos: PlacePhoto[] = []) {
      if (place.id.startsWith('pin:') || place.kind === 'Coordinates') return;
      const previous = recents.find((recent): recent is PlaceRecent => isPlace(recent) && samePlace(recent.place, place));
      const entry: Recent = { place, photo: thumbnail(photos) ?? previous?.photo, viewed: Date.now() };
      if (previous && previous.place.id !== place.id) picked = picked.map((id) => id === previous.place.id ? place.id : id);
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
    /** Every remembered place, newest first. Kept searches aren't places, so they're left out. */
    places: () => placeRecents().map((recent) => recent.place),
  };
}
