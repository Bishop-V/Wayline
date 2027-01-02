// Explore search and browse results: running searches, loading typing suggestions, ranking and paging
// browse cards, refreshing results as the map moves, and fitting the map to the matches.
import { serverHolds } from './server-area';
import { browseHoursLabel } from './browse-hours';
import { extractCuisineOptions } from './cuisine-filter';
import type { MapPlaceHover, MapView } from './map-renderer';
import {
  browseCandidates as defaultBrowseCandidates, categories, kindLabel, nearestBeyond, nearestFirst, normalize,
  noHoursBrowse, parseCoordinates, partialBrowse, pin, placeDetails as defaultPlaceDetails, rankBrowsePlaces, unansweredBrowse, unknownHoursBrowse } from './places';
import type { BrowseQuery, NearbySearchArea, Place, PlaceBounds, Point, PriceLevel } from './places';
import { placeRating as defaultPlaceRating, setMetadataParts, wheelchairBadge } from './place-presentation';
import { renderRows, resultRow, reviewSnippetNote, suggestionSubtitle } from './place-results';
import { directMatch, isCorrectedTerm, loadBrowseTerms as defaultLoadBrowseTerms, parseBrowseQuery, searchPlaces as defaultSearchPlaces, placesToFrame, courierNote, orderSuggestions, suggestedSearches } from './place-search';
import { placeRatings as defaultPlaceRatings } from './reviews';
import { formatDistance } from './route-presentation';
import { action, element, externalLink, icon, message, websiteUrl } from './ui';
import { readMapLink } from './map-links';
import { searchedArea, worldSuggestions as defaultWorldSuggestions } from './world-search';
import type { SearchedArea } from './world-search';

export const liveMatchLimit = 5;
/** How many the server is asked for, so that the ones shown can be put in a better order. */
const suggestionPool = 10;
export const resultsPageSize = 12;

/** How far beyond an empty view the nearest matches may be; past the area the data covers, the nearest known ones can be in another province. */
const nearestReachMetres = 50_000;

export type BrowseLocation = { point: Point; name?: string };

export type SearchPanelHost = {
  /** The results panel container wrapping the explore view. */
  resultsPanel: HTMLElement;
  /** The search input and live suggestion elements outside #view-explore. */
  searchInput: HTMLInputElement;
  liveSearchMatches: HTMLElement;
  liveSearchCredit: HTMLElement;
  /** Filter selects in the search dock. */
  browsePrice: HTMLSelectElement;
  browseRating?: HTMLSelectElement;
  browseCuisine: HTMLSelectElement;
  browseType: HTMLSelectElement;
  /** True when the wide desktop browse layout is active. */
  wideBrowsePane: () => boolean;
  /** The map, once it has loaded. */
  map: () => MapView | undefined;
  hoverPreview: () => MapPlaceHover | undefined;
  /** View and panel state accessors. */
  isExploreView: () => boolean;
  isPanelCollapsed: () => boolean;
  hasFullResults: () => boolean;
  draftingSearch: () => boolean;
  submittedSearch: () => string | undefined;
  setSubmittedSearch: (query: string | undefined) => void;
  searchBeforePlace: () => string | undefined;
  finishPlaceLoading: () => unknown;
  clock24h: () => boolean;
  /** Active browse query and area state. */
  activeBrowse: () => BrowseQuery | undefined;
  setActiveBrowse: (query: BrowseQuery | undefined) => void;
  browseLocation: () => BrowseLocation | undefined;
  setBrowseLocation: (location?: BrowseLocation) => void;
  nearbySearchArea: () => NearbySearchArea | undefined;
  /** Active search abort controller. */
  currentSearch: () => AbortController | undefined;
  setCurrentSearch: (controller: AbortController | undefined) => void;
  /** Map and location helpers. */
  biasPoint: () => Point;
  distanceOrigin: () => Point | undefined;
  onMap: (point: Point) => boolean;
  coverageAt: (point: Point, feature: 'search') => boolean;
  deviceLocation: () => Promise<Point | undefined>;
  cancelInitialLocationCentering: () => void;
  beginSearchLoading: (signal: AbortSignal) => () => void;
  /** UI sync callbacks. */
  selectedPlace: () => Place | undefined;
  syncResultPins: () => void;
  syncResultsMode: () => void;
  syncSearchPanelToggle: () => void;
  syncSearchExtras: () => void;
  syncNearbySearchControl: () => void;
  /** Shows "Search this area" once the map has moved on from the results. */
  syncAreaButton: () => void;
  syncBrowseFilters: () => void;
  updateBrowse: (query: BrowseQuery) => void;
  browseCuisineLabel: (cuisine: string) => string;
  /** Actions on places and searches. */
  searchFor: (query: string) => void;
  selectSearchResult: (place: Place) => void;
  selectPlace: (place: Place) => void;
  openDirectMatch: (place: Place, query: string) => void;
  directionsTo: (place: Place) => void;
  rememberSearch: (query: string, label?: string) => void;
  /** Data and geocoding hooks (defaulting to the app's live implementations). */
  areaAt: (point: Point) => Promise<{ properties: { place: { name: string } } } | undefined>;
  firstPhoneNumber: (value: string) => string | undefined;
  placesWorldwide: (query: string, center: Point) => Promise<Place[]>;
  geocodeEverywhere: (query: string, center: Point, signal: AbortSignal) => { local: Promise<Place[]>; all: Promise<Place[]>; unreachable?: Promise<boolean>; area?: Promise<SearchedArea | undefined> };
  searchPlaces?: typeof defaultSearchPlaces;
  browseCandidates?: typeof defaultBrowseCandidates;
  loadBrowseTerms?: typeof defaultLoadBrowseTerms;
  placeDetails?: typeof defaultPlaceDetails;
  placeRating?: typeof defaultPlaceRating;
  placeRatings?: typeof defaultPlaceRatings;
  worldSuggestions?: typeof defaultWorldSuggestions;
};

export type SearchPanel = {
  readonly pins: Place[];
  readonly ranked: Place[];
  readonly hasViewport: boolean;
  /** Whether the map shows somewhere else than when the results were found. */
  readonly mapMoved: boolean;
  resetCategory(): void;
  syncSelection(): void;
  frameResults(places: Place[]): void;
  showScrollbar(): void;
  updateScroll(nearEnd?: boolean): void;
  displayBrowse(places: Place[], complete?: boolean, preservePages?: boolean): void;
  displayPlaces(heading: string, result: Place[]): void;
  /** Says why what was sent can't be searched for, with nothing listed. */
  showProblem: (text: string) => void;
  renderSuggestions(list: HTMLElement, places: Place[], choose: (place: Place) => void, origin: Point, typed?: string): void;
  displayLiveMatches(result: Place[], searches?: string[]): void;
  loadSuggestions(query: string): Promise<void>;
  refreshArea(): void;
  run(submit?: boolean, frame?: boolean, searchArea?: boolean, parseInput?: boolean): Promise<void>;
};

/** Runs explore search, suggestions and browse results inside #view-explore in index.html. */
export function createSearchPanel(panel: HTMLElement, host: SearchPanelHost): SearchPanel {
  const part = <T extends HTMLElement = HTMLElement>(id: string) => panel.querySelector<T>('#' + id)!;
  const placeDetail = part('place-detail');
  const placeHeading = part('place-heading');
  const exploreStatus = part('explore-status');
  const resultsList = part('place-list');
  const resultsBackToTop = part<HTMLButtonElement>('results-back-to-top');
  const refreshSearch = part<HTMLInputElement>('refresh-search');
  const searchResultCount = part('search-result-count');
  const browseCount = part('browse-count');

  const searchPlaces = host.searchPlaces ?? defaultSearchPlaces;
  const browseCandidates = host.browseCandidates ?? defaultBrowseCandidates;
  const loadBrowseTerms = host.loadBrowseTerms ?? defaultLoadBrowseTerms;
  const placeDetails = host.placeDetails ?? defaultPlaceDetails;
  const placeRating = host.placeRating ?? defaultPlaceRating;
  const placeRatings = host.placeRatings ?? defaultPlaceRatings;
  const worldSuggestions = host.worldSuggestions ?? defaultWorldSuggestions;

  let categoryViewport: ReturnType<MapView['browseViewport']> | undefined;
  let categoryOrigin: Point | undefined;
  let categoryFrame: symbol | undefined;
  let explorePins: Place[] = [];
  let rankedResults: Place[] = [];
  let resultsComplete = false;
  let scrollbarTimer: number | undefined;

  function syncSelection() {
    const open = !placeDetail.hidden;
    const selectedId = host.selectedPlace()?.id;
    for (const button of resultsList.querySelectorAll<HTMLButtonElement>('.browse-place')) {
      if (open && button.dataset.placeId === selectedId) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function renderBrowseRows(places: Place[], append = false) {
    const list = resultsList;
    const now = new Date();
    const active = document.activeElement;
    const restoreId = active instanceof HTMLButtonElement && list.contains(active) ? active.dataset.placeId : undefined;
    let restoreFocus: HTMLButtonElement | undefined;
    const rows = places.map((place) => {
      const card = element('li', 'browse-card');
      const button = element('button', 'browse-place');
      button.type = 'button';
      button.dataset.placeId = place.id;
      if (place.id === restoreId) restoreFocus = button;
      const highlight = () => host.map()?.highlightPlace?.(place);
      const clearHighlight = () => host.map()?.highlightPlace?.();
      // Resting the pointer on a row also shows the place's card at its pin, as Google Maps does, without moving the map.
      card.addEventListener('pointerenter', (event) => {
        highlight();
        if (event.pointerType !== 'touch') host.hoverPreview()?.row(place, card, () => host.map()?.pinAnchor?.(place));
      });
      card.addEventListener('pointerleave', () => {
        clearHighlight();
        host.hoverPreview()?.leave(card);
      });
      button.addEventListener('focus', highlight);
      button.addEventListener('blur', clearHighlight);
      button.addEventListener('click', () => { clearHighlight(); host.hoverPreview()?.hide(); host.selectSearchResult(place); });
      card.addEventListener('click', (event) => {
        if (event.target instanceof Element && !event.target.closest('button, a')) button.click();
      });
      const summary = element('span', 'browse-summary');
      const metadata = element('span', 'browse-meta');
      const nearby = categoryOrigin ? formatDistance(111_195 * Math.hypot(
        (place.point[0] - categoryOrigin[0]) * Math.cos(categoryOrigin[1] * Math.PI / 180), place.point[1] - categoryOrigin[1],
      )) : '';
      const rating = element('span', 'browse-rating');
      rating.hidden = true;
      const availability = element('span', 'browse-meta');
      availability.hidden = true;
      const baseMetadata = [kindLabel(place), place.priceLevel && '$'.repeat(place.priceLevel), nearby];
      setMetadataParts(metadata, baseMetadata);
      summary.append(element('strong', '', place.name), rating, metadata, availability);
      const queryText = (host.submittedSearch() ?? host.searchInput.value).trim();
      const note = courierNoteFor(place, queryText);
      if (note) summary.append(element('span', 'browse-meta', note));
      else if (place.reviewSnippet) {
        summary.append(reviewSnippetNote(place.reviewSnippet, split?.query === queryText ? split.what : queryText, 'browse-meta browse-review-snippet', 'span'));
      }
      button.append(summary);
      const actions = element('div', 'browse-actions');
      actions.append(action('Directions', 'corner-up-right', () => host.directionsTo(place)));
      card.append(button, actions);
      void placeDetails(place).catch(() => place).then((record) => {
        if (!card.isConnected) return;
        // The results are all in one area, so the street is enough. The place's page has the whole address.
        const street = record.street ? [record.houseNumber, record.street].filter(Boolean).join(' ') : record.address?.split(',')[0];
        setMetadataParts(metadata, [...baseMetadata, wheelchairBadge(record.wheelchair), street]);
        const hours = record.openingHours?.trim();
        if (hours) {
          void browseHoursLabel(hours, record, now, host.clock24h()).then((label) => {
            if (!label || !card.isConnected) return;
            if (availability.hasChildNodes()) availability.prepend(' · ');
            availability.prepend(label);
            availability.hidden = false;
          });
        }
        const phone = record.phone ? host.firstPhoneNumber(record.phone) : undefined;
        if (phone) availability.append(availability.hasChildNodes() ? ' · ' : '', element('span', 'browse-phone', phone));
        availability.hidden = !availability.hasChildNodes();
        const url = websiteUrl(record.website);
        if (url) {
          const website = externalLink('Website', url.href);
          website.prepend(icon('globe'));
          actions.prepend(website);
        }
      });
      void placeRating(place).then((summary) => {
        if (!summary || !card.isConnected) return;
        const { score, count } = summary;
        rating.setAttribute('role', 'img');
        rating.setAttribute('aria-label', `${score} out of 5 from ${count} ${count === 1 ? 'review' : 'reviews'}`);
        const stars = element('span', 'browse-stars', '★★★★★');
        const filled = element('span', 'browse-stars-fill', '★★★★★');
        filled.style.width = `${Number(score) * 20}%`;
        stars.append(filled);
        rating.append(score, stars, `(${count.toLocaleString()})`);
        rating.hidden = false;
      });
      return card;
    });
    if (append) list.append(...rows);
    else list.replaceChildren(...rows);
    restoreFocus?.focus({ preventScroll: true });
    syncSelection();
  }

  /** Moves the map to what a search found in the area it named, or to the area when there's nothing. */
  function frameArea({ bounds }: SearchedArea, places: Place[]) {
    const renderer = host.map();
    if (!renderer) return;
    const frame = Symbol();
    categoryFrame = frame;
    const points = places.length ? places.slice(0, resultsPageSize).map(({ point }) => point) : bounds;
    renderer.fitPoints(points.filter(host.onMap), () => {
      if (categoryFrame !== frame) return;
      categoryFrame = undefined;
      categoryViewport = renderer.browseViewport();
      host.syncAreaButton();
    });
  }

  function frameResults(places: Place[]) {
    const renderer = host.map();
    if (!renderer) return;
    const frame = Symbol();
    categoryFrame = frame;
    const points = host.nearbySearchArea()?.bounds
      ?? placesToFrame(host.browseLocation()?.point ?? host.biasPoint(), places, renderer.browseViewport()?.mapBounds)
        .slice(0, resultsPageSize).map(({ point }) => point).filter(host.onMap);
    renderer.fitPoints(points, () => {
      if (categoryFrame !== frame) return;
      categoryFrame = undefined;
      categoryViewport = renderer.browseViewport();
      host.syncAreaButton();
    });
  }

  function showScrollbar() {
    if (!host.hasFullResults() || resultsList.scrollHeight <= resultsList.clientHeight) return;
    resultsList.setAttribute('data-scrollbar', '');
    window.clearTimeout(scrollbarTimer);
    scrollbarTimer = window.setTimeout(() => resultsList.removeAttribute('data-scrollbar'), 1000);
  }

  function updateResultsEnd() {
    if (resultsComplete && rankedResults.length && explorePins.length === rankedResults.length
      && !resultsList.querySelector('.results-end')) {
      const end = element('li', 'results-end', "You've reached the end of the list.");
      if (rankedResults.some((place) => place.source === 'world')) {
        const credit = element('small', 'results-credit');
        credit.append('Places beyond this area from ', externalLink('Photon', 'https://photon.komoot.io/'), '.');
        end.append(credit);
      }
      resultsList.append(end);
    }
  }

  function updateScroll(nearEnd = false) {
    if (!host.hasFullResults() || !resultsList.clientHeight) return;
    const viewport = resultsList.clientHeight;
    const previousCount = explorePins.length;
    let threshold = nearEnd ? 96 : 0;
    while (explorePins.length < rankedResults.length && resultsList.scrollHeight - viewport - resultsList.scrollTop <= threshold) {
      const next = rankedResults.slice(explorePins.length, explorePins.length + resultsPageSize);
      explorePins = explorePins.concat(next);
      renderBrowseRows(next, true);
      threshold = 0;
    }
    if (explorePins.length !== previousCount) {
      updateResultsEnd();
      if (host.isExploreView()) host.syncResultPins();
    }
    const scrollable = resultsList.scrollHeight > viewport;
    resultsList.tabIndex = scrollable ? 0 : -1;
    if (!scrollable) {
      resultsList.removeAttribute('data-scrollbar');
      resultsList.removeAttribute('data-scrollbar-track');
    }
    resultsBackToTop.hidden = !scrollable || resultsList.scrollTop < Math.max(240, viewport * 0.8);
  }

  function displayBrowse(places: Place[], complete = true, preservePages = false) {
    (host.submittedSearch() ? searchResultCount : browseCount).textContent = !places.length ? ''
      : `${places.length} ${places.length === 1 ? 'place' : 'places'}`;
    rankedResults = places;
    resultsComplete = complete;
    explorePins = places.slice(0, preservePages ? Math.max(resultsPageSize, explorePins.length) : resultsPageSize);
    if (!preservePages) resultsList.scrollTop = 0;
    renderBrowseRows(explorePins);
    updateResultsEnd();
    updateScroll();
    if (host.isExploreView()) host.syncResultPins();
  }

  function displayPlaces(heading: string, result: Place[]) {
    placeHeading.textContent = heading;
    placeHeading.hidden = !heading;
    explorePins = host.searchInput.value.trim() ? result : [];
    rankedResults = [];
    resultsComplete = false;
    resultsBackToTop.hidden = true;
    resultsList.removeAttribute('tabindex');
    renderRows(resultsList, result, host.selectSearchResult, undefined, noteFor);
    if (host.isExploreView()) host.syncResultPins();
  }

  /** Says why what was sent can't be searched for, with nothing listed. */
  function showProblem(text: string) {
    host.currentSearch()?.abort();
    host.setSubmittedSearch(undefined);
    host.syncResultsMode();
    displayPlaces('Search results', []);
    exploreStatus.textContent = text;
  }

  function renderSuggestions(list: HTMLElement, places: Place[], choose: (place: Place) => void, origin: Point, typed = '') {
    const counts = new Map<string, number>();
    for (const place of places) {
      const key = normalize(place.name);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const isDuplicate = (place: Place) => (counts.get(normalize(place.name)) ?? 0) > 1;
    renderRows(list, places, choose, (place) =>
      suggestionSubtitle(place, origin, { disambiguate: isDuplicate(place) }),
    (place) => noteFor(place, host.searchInput.value.trim()), typed);
    const buttons = [...list.querySelectorAll<HTMLButtonElement>('.result-row')];
    places.forEach((place, index) => {
      const button = buttons[index];
      if (!button || place.kind === 'Coordinates') return;
      // The street needs the place's own tags, which outside the catalog means a live OpenStreetMap request,
      // so only fetch it for names that repeat in the list. The area comes from local data.
      const needsStreet = isDuplicate(place) && !(place.address || place.street);
      const needsArea = !place.area;
      if (!needsStreet && !needsArea) return;
      void Promise.all([
        needsArea ? host.areaAt(place.point).catch(() => undefined) : Promise.resolve(undefined),
        needsStreet ? placeDetails(place).catch(() => undefined) : Promise.resolve(undefined),
      ]).then(([area, detail]) => {
        if (!button.isConnected) return;
        const next = suggestionSubtitle(place, origin, {
          address: detail?.address,
          area: area?.properties.place.name ?? detail?.area,
          disambiguate: isDuplicate(place),
        });
        const label = button.querySelector('.result-label');
        if (!label) return;
        let small = label.querySelector('small:not(.result-note)');
        if (next) {
          if (!small) { small = element('small'); label.insertBefore(small, label.querySelector('.result-note')); }
          small.textContent = next;
        }
      });
    });
  }

  function displayLiveMatches(result: Place[], searches: string[] = []) {
    const list = host.liveSearchMatches;
    const typed = host.searchInput.value.trim();
    const focused = document.activeElement;
    const focusedSearch = focused instanceof HTMLButtonElement && list.contains(focused) ? focused.dataset.search : undefined;
    renderSuggestions(list, result.slice(0, liveMatchLimit - searches.length), host.selectSearchResult, host.biasPoint(), typed);
    // Searches come before places, as picking "coffee" is likelier than any one café with the word in its name.
    list.prepend(...searches.map((search) => {
      const row = element('li');
      const button = resultRow(icon('search'), search, undefined, () => host.searchFor(search), undefined, typed);
      button.dataset.search = search;
      row.append(button);
      return row;
    }));
    if (focusedSearch) {
      [...list.querySelectorAll('button')].find(({ dataset }) => dataset.search === focusedSearch)?.focus({ preventScroll: true });
    }
    host.liveSearchCredit.hidden = !result.some((place) => place.source === 'world');
    host.syncSearchExtras();
  }

  /** The last search that was read as what to look for and an area. */
  let split: { query: string; what: string } | undefined;
  /** The courier match line for a place, when its name doesn't say. */
  const courierNoteFor = (place: Place, typed = (host.submittedSearch() ?? host.searchInput.value).trim()) =>
    courierNote(split?.query === typed ? split.what : typed, place);
  /** Why a result is listed when its name doesn't say, for the words the results are for. */
  const noteFor = (place: Place, typed = (host.submittedSearch() ?? host.searchInput.value).trim()): string | HTMLElement | undefined => {
    const query = split?.query === typed ? split.what : typed;
    const courier = courierNote(query, place);
    if (courier) return courier;
    if (place.reviewSnippet) return reviewSnippetNote(place.reviewSnippet, query, 'result-note');
    return undefined;
  };

  async function loadSuggestions(query: string) {
    const controller = new AbortController();
    host.setCurrentSearch(controller);
    // A pasted link is read here and sent nowhere, so a link that gives no spot offers nothing until it is sent.
    const link = readMapLink(query);
    const coordinates = link ? ('point' in link ? pin(link.point) : undefined) : parseCoordinates(query);
    if (link && !coordinates) {
      displayLiveMatches([]);
      return;
    }
    const bias = host.biasPoint();
    const [server, searches] = coordinates ? [undefined, []] : await Promise.all([
      worldSuggestions(query, bias, suggestionPool, controller.signal),
      loadBrowseTerms().then((terms) => suggestedSearches(query, terms)),
    ]);
    if (controller.signal.aborted) return;
    const nearby = coordinates ? (host.onMap(coordinates.point) ? [coordinates] : [])
      : server?.length ? server : await searchPlaces(query, bias, [], suggestionPool).catch(() => []);
    const result = orderSuggestions(query, nearby, liveMatchLimit);
    if (controller.signal.aborted || !host.draftingSearch()) return;
    displayLiveMatches(result, searches);
    // Then look beyond the region's own index, once typing pauses, unless a place nearby already has exactly that name.
    if (coordinates || query.length < 3 || directMatch(query, bias, nearby)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (controller.signal.aborted) return;
    const world = await host.placesWorldwide(query, bias);
    if (controller.signal.aborted || !host.draftingSearch()) return;
    const found = searchedArea(world);
    if (found?.places.length) {
      displayLiveMatches(found.places, searches);
      return;
    }
    if (!world.length) return;
    const merged = await searchPlaces(query, bias, [...nearby, ...world], 2 * suggestionPool).catch(() => nearby);
    if (!controller.signal.aborted && host.draftingSearch()) {
      displayLiveMatches(orderSuggestions(query, merged, liveMatchLimit), searches);
    }
  }

  /** Whether two views of the map differ by more than a hundredth of the first one's size. */
  function differs([[west, south], [east, north]]: PlaceBounds, [[west2, south2], [east2, north2]]: PlaceBounds) {
    return Math.max(Math.abs(west2 - west), Math.abs(east2 - east)) > (east - west) * 0.01
      || Math.max(Math.abs(south2 - south), Math.abs(north2 - north)) > (north - south) * 0.01;
  }

  /** Compares the whole map, as opening a place beside the results covers more of it without moving it. */
  function mapMoved() {
    const viewport = host.map()?.browseViewport();
    return Boolean(viewport && categoryViewport && !categoryFrame) && differs(categoryViewport!.mapBounds, viewport!.mapBounds);
  }

  function refreshArea() {
    const collapsed = host.isPanelCollapsed();
    const mapView = host.map();
    if (host.draftingSearch() || !host.isExploreView() || (host.resultsPanel.hidden && !collapsed) || !host.hasFullResults()
      || !categoryViewport || !mapView || categoryFrame) return;
    if (!refreshSearch.checked) return;
    if (!collapsed && !host.wideBrowsePane() && !placeDetail.hidden) return;
    if (differs(categoryViewport.bounds, mapView.browseViewport().bounds)) {
      host.setBrowseLocation();
      const browse = host.activeBrowse();
      if (browse?.near) host.setActiveBrowse({ ...browse, near: undefined });
      host.syncNearbySearchControl();
      void run(false, false, true);
    }
  }

  async function run(submit = false, frame = false, searchArea = false, parseInput = false) {
    host.cancelInitialLocationCentering();
    host.currentSearch()?.abort();
    const controller = new AbortController();
    host.setCurrentSearch(controller);
    const finish = host.beginSearchLoading(controller.signal);
    const typed = parseInput ? host.searchInput.value.trim() : host.submittedSearch() ?? (host.searchBeforePlace() ?? host.searchInput.value).trim();
    // Once the map has been moved, "Search this area" looks for the thing alone: the area is now the map's.
    const query = searchArea && split?.query === typed ? split.what : typed;
    exploreStatus.textContent = (submit || (searchArea && host.submittedSearch())) && query ? 'Searching…' : '';
    try {
      if (parseInput && submit && query && !parseCoordinates(query)) {
        const terms = await loadBrowseTerms();
        // A place called what was typed is meant before a kind of place that is spelled almost like it.
        const named = isCorrectedTerm(query, terms)
          && (await host.placesWorldwide(query, host.biasPoint())).some(({ name }) => normalize(name) === normalize(query));
        const parsed = named ? undefined : parseBrowseQuery(query, terms);
        if (controller.signal.aborted || !host.isExploreView()) return;
        if (!host.activeBrowse() && parsed) host.updateBrowse(parsed);
        const active = host.activeBrowse();
        if (active && parsed?.near) host.setActiveBrowse({ ...active, near: parsed.near });
        if (!host.activeBrowse()) {
          host.setSubmittedSearch(query);
          host.syncResultsMode();
        }
        frame = host.hasFullResults();
        host.syncSearchPanelToggle();
      }
      const textSearch = host.submittedSearch();
      const activeBrowse = host.activeBrowse();
      if (activeBrowse) {
        const browse = activeBrowse;
        const requestedViewport = host.map()?.browseViewport();
        if (submit && browse.nearMe) {
          const location = await host.deviceLocation();
          if (controller.signal.aborted) return;
          host.setBrowseLocation(location ? { point: location } : undefined);
        }
        if (browse.near && !host.browseLocation() && !searchArea) {
          const bias = host.biasPoint();
          const [local] = await searchPlaces(browse.near, bias, [], 1);
          if (controller.signal.aborted) return;
          const anchor = local ?? (submit
            ? (await searchPlaces(browse.near, bias, await host.geocodeEverywhere(browse.near, bias, controller.signal).all, 1))[0]
            : undefined);
          if (controller.signal.aborted) return;
          if (!anchor || !host.onMap(anchor.point)) {
            placeHeading.hidden = true;
            displayBrowse([]);
            exploreStatus.textContent = 'Could not find ' + browse.near + ' on the map.';
            return;
          }
          host.setBrowseLocation({ point: anchor.point, name: anchor.name });
          host.syncNearbySearchControl();
        }
        const location = host.browseLocation();
        const center = location?.point ?? (frame ? host.biasPoint() : requestedViewport?.center ?? host.biasPoint());
        // With no location to search around, search what the map shows, never the whole place catalog ranked
        // from the map's centre: on a wide view that listed places in another city as "nearby". A new search
        // counts the whole map, including what sits behind the side panel, since its results are then framed
        // beside the panel; moving the map and searching again counts only the part left in view.
        const viewBounds = frame ? requestedViewport?.mapBounds : requestedViewport?.bounds;
        const bounds = !location ? viewBounds : undefined;
        const area = host.nearbySearchArea();
        const options = {
          spread: !browse.nearMe && !location?.name && (frame || Boolean(bounds)),
          kind: host.browseType.value || undefined,
          bounds,
          area,
        };
        const candidates = await browseCandidates(browse, center, options);
        const ratings = browse.minRating ? await placeRatings() : undefined;
        if (controller.signal.aborted) return;
        const rating = ratings && ((place: Place) => ratings(place)?.score);
        const result = rankBrowsePlaces(browse, center, candidates, { ...options, rating }, candidates.length);
        // Nothing matches in view: list the nearest matches beyond it, as Google Maps does, without moving the map.
        const nearest = !result.length && bounds ? await nearestBeyond(bounds, async (areaBounds) => controller.signal.aborted ? [] : rankBrowsePlaces(browse, center,
          await browseCandidates(browse, center, { ...options, bounds: areaBounds, area: undefined }), { ...options, spread: false, bounds: areaBounds, rating }, Infinity),
        resultsPageSize, nearestReachMetres) : [];
        if (controller.signal.aborted) return;
        // Which matches are nearest is judged from the middle of the map, but each row shows its distance from the
        // location when there is one, so list them in that order.
        const from = host.distanceOrigin();
        const shown = result.length ? result : from ? nearestFirst(nearest, from) : nearest;
        const priceLevels = new Set((result.length ? candidates : nearest).flatMap(({ priceLevel }) => priceLevel ? [priceLevel] : []));
        host.browsePrice.disabled = !browse.priceLevel && !priceLevels.size;
        host.browsePrice.options[0].text = host.browsePrice.disabled ? 'No price data' : 'Any price';
        if (host.browsePrice.parentElement) host.browsePrice.parentElement.hidden = host.browsePrice.disabled;
        for (const option of Array.from(host.browsePrice.options).slice(1)) {
          option.disabled = !priceLevels.has(Number(option.value) as PriceLevel) && option.value !== host.browsePrice.value;
        }
        if (host.browseRating) {
          const ratingPool = result.length ? candidates : nearest;
          const select = host.browseRating;
          void (ratings ? Promise.resolve(ratings) : placeRatings()).then((lookup) => {
            if (controller.signal.aborted) return;
            const disabled = !browse.minRating && !ratingPool.some((place) => lookup(place) !== undefined);
            select.disabled = disabled;
            if (select.parentElement) select.parentElement.hidden = disabled;
          }).catch(() => undefined);
        }
        const category = browse.category ? categories[browse.category].title : browse.kind ? kindLabel({ kind: browse.kind }) : 'Places';
        const near = location?.name ? 'near ' + location.name : location ? 'nearby' : nearest.length ? 'near this area' : 'in this area';
        const hours = browse.allDay ? 'open 24 hours' : browse.openNow ? 'open now' : '';
        const scope = hours && location?.name ? near + ' · ' + hours.replace('o', 'O') : hours || near;
        placeHeading.textContent = (browse.cuisine ? host.browseCuisineLabel(browse.cuisine) : category) + ' ' + scope;
        placeHeading.hidden = false;
        // Places beyond the view show how far they are from the middle of the map, unless there's a better place to measure from.
        const [[west, south], [east, north]] = bounds ?? [[0, 0], [0, 0]];
        categoryOrigin = from ?? (nearest.length ? [(west + east) / 2, (south + north) / 2] : undefined);
        if (!host.browseType.value) {
          const types = new Map(shown.map((place) => [place.kind, kindLabel(place)]));
          host.browseType.replaceChildren(new Option('All types', ''), ...[...types].map(([kind, label]) => new Option(label, kind)));
        }
        if (!browse.cuisine) {
          const cuisines = extractCuisineOptions(shown);
          host.browseCuisine.replaceChildren(
            new Option('Any cuisine', ''),
            ...cuisines.map(({ value, label }) => new Option(label, value)),
          );
          host.browseCuisine.value = '';
          if (host.browseCuisine.parentElement) host.browseCuisine.parentElement.hidden = cuisines.length < 2;
        } else {
          if (![...host.browseCuisine.options].some((option) => option.value === browse.cuisine)) {
            host.browseCuisine.append(new Option(host.browseCuisineLabel(browse.cuisine), browse.cuisine));
          }
          host.browseCuisine.value = browse.cuisine;
          if (host.browseCuisine.parentElement) host.browseCuisine.parentElement.hidden = false;
        }
        displayBrowse(shown);
        if (submit && parseInput) host.rememberSearch(query, browse.cuisine ? host.browseCuisineLabel(browse.cuisine) : category);
        categoryViewport = frame ? host.map()?.browseViewport() : requestedViewport;
        if (frame && host.isExploreView() && !host.resultsPanel.hidden && placeDetail.hidden && !host.finishPlaceLoading()
          && (result.length || area)) frameResults(result);
        // A server that says which area it has places for has nothing to list anywhere else, which isn't the same as
        // there being no such place there.
        const notHeld = !shown.length && !await serverHolds(center);
        if (controller.signal.aborted) return;
        // What isn't known isn't the same as there being none: hours and ratings the data lacks, or an area too wide
        // to read all of.
        const noHours = unknownHoursBrowse.has(candidates);
        const noRatings = Boolean(browse.minRating) && candidates.length > 0 && !candidates.some((place) => rating?.(place) !== undefined);
        const partial = partialBrowse.has(candidates);
        const statusText = [browse.nearMe && (location ? 'Near your location' : 'Location unavailable, showing this area'),
          !shown.length && candidates === unansweredBrowse ? 'Places couldn’t be loaded. Check your connection and try again.'
            : notHeld ? 'This server has no places for this area.'
            : !shown.length && noHoursBrowse.has(candidates) ? 'Opening hours aren’t known for places here.'
            : !shown.length && noHours ? `No places here are known to be ${browse.allDay ? 'open 24 hours' : 'open now'}.`
            : !shown.length && noRatings ? 'Ratings aren’t known for places here.'
            : !result.length && (nearest.length ? 'None in this area. Showing the nearest ones outside it.'
            : partial ? 'This area is too large to search all of. Zoom in to see more.'
            : bounds ? 'No matching places found.' : 'No matching places nearby.'),
          shown.length > 0 && noHours && 'Places with no known hours aren’t listed.'].filter(Boolean).join(' · ');
        const hasActiveFilters = Boolean(browse.openNow || browse.allDay || browse.minRating || browse.priceLevel || browse.kind || browse.cuisine);
        if (!shown.length && hasActiveFilters) {
          const clear = element('button', 'text-button explore-clear-filters', 'Clear filters');
          clear.type = 'button';
          clear.addEventListener('click', () => {
            const current = host.activeBrowse();
            host.setActiveBrowse({
              category: current?.category,
              nearMe: current?.nearMe,
              near: current?.near,
            });
            host.browseType.value = '';
            host.syncBrowseFilters();
            void run();
          });
          exploreStatus.replaceChildren(document.createTextNode(statusText), clear);
        } else {
          exploreStatus.textContent = statusText;
        }
        return;
      }
      if (!query) {
        displayPlaces('', []);
        return;
      }
      const coordinates = parseCoordinates(query);
      if (coordinates) {
        if (!submit) {
          displayLiveMatches(host.onMap(coordinates.point) ? [coordinates] : []);
          return;
        }
        if (!host.onMap(coordinates.point)) {
          displayPlaces('Search results', []);
          exploreStatus.textContent = 'These coordinates are outside the map.';
          return;
        }
        displayPlaces('Search results', [coordinates]);
        exploreStatus.textContent = '';
        host.selectPlace(coordinates);
        return;
      }
      const viewport = host.map()?.browseViewport();
      const location = host.browseLocation();
      const center = location?.point ?? (searchArea ? viewport?.center ?? host.biasPoint() : host.biasPoint());
      const area = host.nearbySearchArea();
      const bounds = area ?? (searchArea ? viewport?.bounds : undefined);
      const remote = submit || textSearch ? host.geocodeEverywhere(query, center, controller.signal) : undefined;
      const present = (result: Place[], complete: boolean, preservePages = false) => {
        if (textSearch) {
          placeHeading.textContent = location?.name ? 'Search results near ' + location.name : 'Search results';
          placeHeading.hidden = false;
          categoryOrigin = host.distanceOrigin();
          displayBrowse(result, complete, preservePages);
        } else displayLiveMatches(result);
      };
      const limit = textSearch ? Infinity : liveMatchLimit;
      // Where the place index doesn't reach, search the named places on the map around the view instead.
      const onMapNearby = host.coverageAt(center, 'search') ? [] : host.map()?.namedPlacesNearby?.() ?? [];
      const local = await searchPlaces(query, center, onMapNearby, limit, bounds);
      if (controller.signal.aborted) return;
      // Only a search that was just typed and sent opens a place by itself, never a search of an area or near a place.
      const opensDirectly = submit && textSearch && !searchArea && !location;
      const indexed = host.coverageAt(center, 'search');
      const direct = opensDirectly && indexed ? directMatch(query, center, local) : undefined;
      if (direct) {
        controller.abort();
        host.openDirectMatch(direct, query);
        return;
      }
      present(local, !remote);
      if (!remote) {
        exploreStatus.textContent = '';
        return;
      }
      // The region's own answers show first; the worldwide ones join them when they come.
      const regional = await remote.local;
      if (controller.signal.aborted) return;
      if (regional.length) {
        const partial = await searchPlaces(query, center, [...regional, ...onMapNearby], limit, bounds);
        if (controller.signal.aborted) return;
        const regionalDirect = opensDirectly ? directMatch(query, center, partial) : undefined;
        if (regionalDirect) {
          controller.abort();
          host.openDirectMatch(regionalDirect, query);
          return;
        }
        present(partial, false, true);
      }
      const matches = await remote.all;
      if (controller.signal.aborted) return;
      // The server read the words as what and where, and nothing here is called all of them.
      const found = local.length || searchArea ? undefined : await remote.area;
      if (controller.signal.aborted) return;
      if (found) {
        // A kind of place ("coffee") is the category search, in that area.
        const kindOfPlace = textSearch ? parseBrowseQuery(found.what, await loadBrowseTerms()) : undefined;
        if (controller.signal.aborted) return;
        if (kindOfPlace) {
          if (submit) host.rememberSearch(query);
          host.updateBrowse(kindOfPlace);
          host.setBrowseLocation({ point: found.point, name: found.name });
          host.syncNearbySearchControl();
          void run(false, true);
          return;
        }
        const places = found.places;
        const only = opensDirectly ? directMatch(found.what, found.point, places) : undefined;
        if (only) {
          controller.abort();
          host.openDirectMatch(only, query);
          return;
        }
        split = { query, what: found.what };
        present(places, true);
        if (textSearch) placeHeading.textContent = 'Search results in ' + found.name;
        exploreStatus.textContent = places.length ? '' : `No matches for “${found.what}” in ${found.name}.`;
        if (opensDirectly && places.length) host.rememberSearch(query);
        if (textSearch) {
          categoryViewport = viewport;
          if (frame && host.isExploreView() && !host.resultsPanel.hidden && placeDetail.hidden && !host.finishPlaceLoading()) {
            frameArea(found, places);
          }
        }
        return;
      }
      const result = matches.length ? await searchPlaces(query, center, [...matches, ...onMapNearby], limit, bounds) : local;
      if (controller.signal.aborted) return;
      const remoteDirect = opensDirectly ? directMatch(query, center, result) : undefined;
      if (remoteDirect) {
        controller.abort();
        host.openDirectMatch(remoteDirect, query);
        return;
      }
      if (matches.length) present(result, true, true);
      else if (textSearch) {
        resultsComplete = true;
        updateResultsEnd();
        updateScroll();
      }
      // A search that listed places is kept in Recents, so it can be run again from there.
      if (opensDirectly && result.length) host.rememberSearch(query);
      if (textSearch) {
        categoryViewport = viewport;
        if (frame && host.isExploreView() && !host.resultsPanel.hidden && placeDetail.hidden && !host.finishPlaceLoading()
          && (result.length || area)) frameResults(result);
      }
      // Finding nothing only counts when the search beyond this device answered.
      // Matches that are all far off in the server's own region are listed, with the map left where it is.
      const onlyFarAway = Boolean(textSearch && !bounds && result.length) && !placesToFrame(center, result).length;
      const unreachable = (!result.length || onlyFarAway) && await remote.unreachable;
      if (controller.signal.aborted) return;
      exploreStatus.textContent = unreachable ? 'Search couldn’t be reached. Check your connection and try again.'
        : onlyFarAway ? 'No matches near here. These are farther away.'
        : result.length ? '' : bounds ? 'No matching places in this area.'
        : `Can’t find “${query}”. Check the spelling, or try adding a city.`;
      if (!result.length) placeHeading.hidden = true;
    } catch (error) {
      if (!controller.signal.aborted) exploreStatus.textContent = message(error);
    } finally {
      finish();
      if (!controller.signal.aborted) host.syncAreaButton();
    }
  }

  return {
    get pins() { return explorePins; },
    get ranked() { return rankedResults; },
    get hasViewport() { return Boolean(categoryViewport); },
    get mapMoved() { return mapMoved(); },
    resetCategory() {
      categoryViewport = undefined;
      categoryFrame = undefined;
      categoryOrigin = undefined;
    },
    syncSelection,
    frameResults,
    showScrollbar,
    updateScroll,
    displayBrowse,
    displayPlaces,
    showProblem,
    renderSuggestions,
    displayLiveMatches,
    loadSuggestions,
    refreshArea,
    run,
  };
}
