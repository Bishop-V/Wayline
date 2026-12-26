// The searches and places last picked from the search box, listed under it while it's empty. They stay in this browser.
import { normalize, osmFeature } from './places';
import type { Place } from './places';
import { resultRow } from './place-results';
import { element, icon } from './ui';

export type RecentSearch = { query: string } | { place: Place };

const keepLimit = 20;
const showLimit = 5;

type RecentSearchesHost = {
  /** The list under the search box. */
  panel: HTMLElement;
  read(): unknown;
  store(searches: RecentSearch[]): void;
  /** Runs a search again, or opens a place. */
  pick(entry: RecentSearch): void;
  /** Called after someone removes an entry. */
  removed(): void;
  /** Opens the full Recents panel. */
  more(): void;
};

const queryKey = (query: string) => 'query:' + normalize(query);
const entryKey = (entry: RecentSearch) => 'query' in entry ? queryKey(entry.query) : osmFeature(entry.place) ?? entry.place.id;

export function createRecentSearches({ panel, read, store, pick, removed, more }: RecentSearchesHost) {
  const kept = read();
  let searches: RecentSearch[] = Array.isArray(kept) ? kept : [];
  let rendered: RecentSearch[] | undefined;

  /** Puts a search at the top, in place of the same search or of the words that found the same place. */
  function remember(entry: RecentSearch) {
    const replaced = new Set([entryKey(entry), ...('place' in entry ? [queryKey(entry.place.name)] : [])]);
    searches = [entry, ...searches.filter((item) => !replaced.has(entryKey(item)))].slice(0, keepLimit);
    store(searches);
  }

  /** Drops the words of a search that opened a place directly, before that place is remembered. */
  function forgetQuery(query: string) {
    const typed = queryKey(query);
    searches = searches.filter((item) => entryKey(item) !== typed);
  }

  function removeButton(entry: RecentSearch, title: string) {
    const remove = element('button', 'icon-button recent-search-remove');
    remove.type = 'button';
    remove.title = 'Remove';
    remove.setAttribute('aria-label', `Remove ${title} from recent searches`);
    remove.append(icon('x'));
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      searches = searches.filter((candidate) => candidate !== entry);
      store(searches);
      render();
      removed();
    });
    return remove;
  }

  function row(entry: RecentSearch) {
    const title = 'query' in entry ? entry.query : entry.place.name;
    const place = 'place' in entry ? entry.place : undefined;
    const subtitle = place && (place.address || (place.houseNumber && place.street && `${place.houseNumber} ${place.street}`) || place.area);
    const item = element('div', 'recent-search-item');
    item.append(resultRow(icon('clock'), title, subtitle, () => pick(entry)), removeButton(entry, title));
    return item;
  }

  function render() {
    if (rendered === searches) return;
    rendered = searches;
    // As on Google Maps, the list ends with a way into the full Recents panel.
    const all = element('button', 'text-button more-recent-searches', 'More from recent history');
    all.type = 'button';
    all.addEventListener('click', more);
    panel.replaceChildren(...searches.slice(0, showLimit).map(row), all);
  }

  return { all: () => searches, remember, forgetQuery, render };
}
