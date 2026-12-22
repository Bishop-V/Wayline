import './style.css';

import region from '../config/region.json';
import { areaAt, areaByReference, areaForPlace, isNameOnly, isPopulatedPlace, loadAreas } from './areas';
import { liveOverview, remoteArea } from './admin-areas';
import type { MapArea } from './areas';
import { onMovePlace, openContribution, renderPlaceContribution, reportProblemAt } from './contribute';
import type { EditorHooks } from './place-editor';
import { addPlacesEnabled, contributionsEnabled, fullEditorEnabled, osmWebsite } from './osm-api';
import { onAccountChange, setupAccount } from './account';
import { stationDepartures } from './departure-board';
import { setupIndoorMap } from './indoor';
import { setupLiveTransit } from './live-transit';
import { renderLocalityRecommendations, renderLocalityWeather } from './locality-details';
import { createPlaceHover } from './map-place-preview';
import type { MapClick, MapPlaceHover, MapView, MeasureEdit } from './map-renderer';
import { createContextMenu, mapMenuItems, watchMapMenuGestures } from './map-context-menu';
import { setupMapLayers } from './map-layers-ui';
import { dialogOpen, matchKeyboardShortcut, shortcutGroups } from './keyboard-shortcuts';
import { setupRecents } from './recents';
import {
  clampEmbedSize, embedIframeHtml, embedPresets, embedUrlFromAppUrl, mapHash, parseMapHash,
} from './embed-code';
import type { EmbedPreset } from './embed-code';
import { formatCoordinates, formatMeasuredArea, formatMeasuredDistance, formatShortMeasuredDistance, pathLength, polygonArea } from './map-measure';
import { onDistanceUnitsChange, parseDistanceUnitPreference, readDistanceUnitPreference, saveDistanceUnitPreference } from './distance-units';
import { extractCuisineOptions, formatCuisineLabel } from './cuisine-filter';
import type { Theme } from './map-style';
import { decodeLine, geocode, hasRouteElevation, nearbyAddress, routeDistance } from './motis';
import { parseDriveAvoid, readDriveAvoid, saveDriveAvoid } from './drive-options';
import type { DriveAvoidOption } from './drive-options';
import { addressHash, panelKey, parseAddress } from './address';
import type { AddressPanel } from './address';
import { parseRouteLink, routeLinkHash } from './route-link';
import type { LinkStop, RouteLink } from './route-link';
import { createRouteSearchPanel, journeyRouteLine } from './route-search';
import { planRoute } from './routing';
import { valhallaServes } from './valhalla';
import type { StreetMode } from './valhalla';
import type { Journey, Mode, RouteOptions, RouteTiming } from './motis';
import { createModeTimes, formatModeTime, noTripReason, travelModes } from './mode-times';
import type { ModeTime, TravelMode } from './mode-times';
import { setupOffline } from './offline';
import { createPhotoViewer } from './photo-viewer';
import { placeHours, serverHoursStatus } from './place-hours';
import type { ServerOpenState } from './place-hours';
import { browseHoursLabel, renderHoursStatus } from './browse-hours';
import { setPlacePhoto } from './place-photos';
import { renderPlaceMedia } from './place-media';
import { localitySubtitle, placeRating, renderGoodToKnow, setMetadataParts, wheelchairBadge, wheelchairLabels } from './place-presentation';
import { renderRows, resultRow, suggestionSubtitle } from './place-results';
import { savedListsView } from './saved-lists-ui';
import { shownSavedPlaces } from './saved-lists';
import { directMatch, loadBrowseTerms, parseBrowseQuery, searchPlaces } from './place-search';
import { worldSearch, worldSuggestions } from './world-search';
import {
  browseCandidates, categories, findPlaceByReference, isBusiness, kindLabel, nearbyAreaAt, nearestBeyond, normalize, osmFeature,
  parseCoordinates, pin, placeDetails, placeOverview, placePhotos, placeReference, rankBrowsePlaces, samePlace, serverOpenState,
} from './places';
import type { BrowseQuery, Category, NearbySearchArea, Place, PlaceOverview, PlacePhoto, Point, PriceLevel } from './places';
import { poiIcon } from './poi-symbols';
import { liveCoverPhotos } from './commons-live';
import { asset, coverageAt, onlineBasemap, onMap, showMapStatus } from './region';
import { coverageProblem } from './trip-coverage';
import { saveLocation, saveView, startView } from './start-view';
import type { StartView } from './start-view';
import { deviceTimeZone, timeZoneAt, zonedDateFormat } from './region-time';
import {
  noteReviewChange, originalReviewUrl, placeRatings, placeReviews, reviewLicenses, reviewPlaceUrl, reviewSummary, sortReviews,
  withRecentChanges,
} from './reviews';
import type { Review } from './reviews';
import {
  maximumOpinion, newReview, placeSubject, reviewDeletion, reviewEdit, reviewerPage, signPayload, submitReview,
} from './mangrove';
import type { ReviewDraft } from './mangrove';
import { forgetReviewKeys, ownReviewers, signingKey } from './review-key';
import { reviewerPictureAddress, serverReviewerPictures, thisSite } from './server-api';
import type { AccountReviewKey, WaylineAccount } from './account-api';
import { accountName } from './account-picture-rules';
import type { ReviewSort } from './reviews';
import { createJourneyCard, formatDistance, renderCyclingElevation, renderJourneyDetail, transitCredit } from './route-presentation';
import { canNavigate } from './navigation-support';
import { setupTooltips } from './tooltips';
import { action, byId, element, externalLink, icon, iconAction, initializeIcons, message, setControlLabel, websiteUrl } from './ui';
import { areaForecast, weatherCell } from './weather';

declare global {
  interface Window {
    __waylineRenderer?: 'maplibre' | 'leaflet';
    __waylineReady?: () => Promise<void>;
  }
}

initializeIcons();

function setupChipScroll(bar: HTMLElement, list: HTMLElement, previous: HTMLButtonElement, next: HTMLButtonElement) {

  function updateEnds() {
    previous.setAttribute('aria-disabled', String(list.scrollLeft <= 1));
    next.setAttribute('aria-disabled', String(list.scrollLeft + list.clientWidth >= list.scrollWidth - 1));
  }

  function resize() {
    const overflowing = list.clientWidth > 0 && list.scrollWidth > list.clientWidth + 1;
    previous.hidden = next.hidden = !overflowing;
    updateEnds();
  }

  function move(forward: boolean) {
    const control = forward ? next : previous;
    if (control.getAttribute('aria-disabled') === 'true') return;
    const { left, right } = list.getBoundingClientRect();
    const gutter = control.offsetWidth;
    const chips = [...list.children].filter((chip) => chip.getClientRects().length).map((chip) => chip.getBoundingClientRect());
    const target = forward ? chips.find((chip) => chip.right > right - gutter)
      : chips.reverse().find((chip) => chip.left < left + gutter);
    const distance = target ? (forward ? target.left - left - gutter : target.right - right + gutter) : 0;
    const step = Math.max(gutter, list.clientWidth / 2);
    const offset = forward ? Math.max(step, distance) : Math.min(-step, distance);
    list.scrollBy({ left: offset, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }

  previous.addEventListener('click', () => move(false));
  next.addEventListener('click', () => move(true));
  list.addEventListener('scroll', updateEnds, { passive: true });
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(resize);
    observer.observe(bar);
  } else window.addEventListener('resize', resize);
  new MutationObserver(resize).observe(list, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
  resize();
}
function readLocal<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem('wayline:' + key) ?? localStorage.getItem('bowmap:' + key);
    return JSON.parse(value ?? 'null') as T ?? fallback;
  }
  catch { return fallback; }
}
function storeLocal(key: string, value: unknown) {
  try { localStorage.setItem('wayline:' + key, JSON.stringify(value)); return true; }
  catch { return false; }
}
type View = 'explore' | 'route' | 'saved' | 'recents';
type Destination = 'to' | `stop-${number}`;
type Endpoint = 'from' | Destination;
type RecentSearch = { query: string } | { place: Place };
const views: View[] = ['explore', 'route', 'saved', 'recents'];
const searchInput = byId<HTMLInputElement>('search-input');
const searchLoading = byId('search-loading');
const cancelNearbySearch = byId<HTMLButtonElement>('cancel-nearby-search');
const nearbySuggestions = byId('nearby-suggestions');
const nearbySuggestionsList = byId('nearby-suggestions-list');
const recentSearchPanel = byId('recent-searches');
const searchDropdown = byId('search-dropdown');
const liveSearch = byId('live-search');
const liveSearchMatches = byId('live-search-matches');
const liveSearchCredit = byId('live-search-credit');
const liveMatchLimit = 5;
const weatherPanel = byId('area-weather');
const routeForm = byId<HTMLFormElement>('route-form');
const exploreStatus = byId('explore-status');
const routeStatus = byId('route-status');
const savedStatus = byId('saved-status');
const resultsPanel = byId('results-panel');
const panelContent = byId('panel-content');
const resultsScroll = byId('results-scroll');
const resultsList = byId('place-list');
const resultsBackToTop = byId<HTMLButtonElement>('results-back-to-top');
const resultsPageSize = 12;
const wideBrowsePane = matchMedia('(min-width: 1200px)');
const sidebarFits = matchMedia('(min-width: 900px)');
const searchDetailBack = byId<HTMLButtonElement>('search-detail-back');
const panelEdgeToggle = byId('panel-edge-toggle');
const droppedPin = byId('dropped-pin');
const browseType = byId<HTMLSelectElement>('browse-type');
const browseCategory = byId<HTMLSelectElement>('browse-category');
const browseOpen = byId<HTMLInputElement>('browse-open-now');
const browseRating = byId<HTMLSelectElement>('browse-rating');
const browsePrice = byId<HTMLSelectElement>('browse-price');
const browseCuisine = byId<HTMLSelectElement>('browse-cuisine');
const refreshSearch = byId<HTMLInputElement>('refresh-search');
const searchResultArea = byId<HTMLButtonElement>('search-result-area');
const mapMenu = byId<HTMLDialogElement>('map-menu');
const settings = byId<HTMLDialogElement>('settings');
const themeSelect = byId<HTMLSelectElement>('theme-preference');
const distanceUnitsSelect = byId<HTMLSelectElement>('distance-units-preference');
const clockSwitch = byId<HTMLInputElement>('clock-preference');
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const menuButtons = document.querySelectorAll<HTMLButtonElement>('button[aria-controls="map-menu"]');
const about = byId<HTMLDialogElement>('about');
const gallery = createPhotoViewer({
  theme: () => theme,
  copyLink: (url, button) => { void copyToClipboard(url, 'Copy this photo link', button); },
  showMap() {
    setPanelOpen(false, true);
    focusMap();
  },
  exit() {
    cancelPlaceSelection();
    selected = undefined;
    detailReturnFocus = undefined;
    if (view !== 'explore') switchView('explore');
    closeSearchPanel();
    mapView?.clearMark();
    focusMap();
  },
  search(query) {
    searchInput.value = query;
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    byId<HTMLFormElement>('search-form').requestSubmit();
    searchInput.focus({ preventScroll: true });
  },
});
const photoViewer = gallery.dialog;
const searchDock = byId('search-form').parentElement!;
const sidebar = byId('map-sidebar');
const sidebarSwitch = byId<HTMLInputElement>('show-sidebar');
const routeInputs: Record<Endpoint, HTMLInputElement> = { from: byId('route-from'), to: byId('route-to') };
const routeDestinations = byId('route-destinations');
const routeAddStop = byId<HTMLButtonElement>('route-add-stop');
const routeTransit = routeForm.querySelector<HTMLInputElement>('input[value="TRANSIT"]')!;
const routeStops: Destination[] = ['to'];
const maxDestinations = 9;
const routeDate = byId<HTMLInputElement>('route-date');
const routeTiming = byId<HTMLSelectElement>('route-timing');
const routeSuggestions = byId('route-suggestions');
const routePlaces = byId('route-place-list');
const routeLocation = byId<HTMLButtonElement>('route-location');
const routeSuggestionStatus = byId('route-suggestion-status');
const endpoints: Partial<Record<Endpoint, Place>> = {};
/** Travel times on the mode tabs for the trip in the form. */
const modeTimes = createModeTimes<Journey>({ onChange: showModeTime });
const savedHistory = readLocal<RecentSearch[]>('recent-searches', []);
let recentSearches = Array.isArray(savedHistory) ? savedHistory : [];
let renderedRecentSearches: RecentSearch[] | undefined;
let searchExtrasDismissed = false;
let searchDropdownRequested = false;
let draftingSearch = false;
let weatherRequest: { cell: string; until: number } | undefined;
let recentRoutePlaces = readLocal<Place[]>('route-recent', []);
let themePreference = readLocal<Theme | 'system'>('theme', 'system');
if (themePreference !== 'light' && themePreference !== 'dark') themePreference = 'system';
const preferredTheme = (): Theme => themePreference === 'system' ? systemTheme.matches ? 'dark' : 'light' : themePreference;
let theme = preferredTheme();
let clock24h = readLocal('clock-24h', false);
let view: View = 'explore';
let currentSearch: AbortController | undefined;
let currentRoute: AbortController | undefined;
let pendingRouteOrigin: symbol | undefined;
let currentRouteSuggestions: AbortController | undefined;
let routeSuggestionSide: Endpoint | undefined;
let routeSuggestionTimer: number | undefined;
let addressLookup: AbortController | undefined;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let selected: Place | undefined;
let areaOrigin: Place | undefined;
let selectedArea: MapArea | undefined;
let shareRequest = 0;
let finishPlaceLoading: (() => void) | undefined;
const searchLoads = new Set<symbol>();

let activeBrowse: BrowseQuery | undefined;
let submittedSearch: string | undefined;
let refreshOnMove = readLocal<boolean>('refresh-search-on-move', false) === true;
let browseLocation: { point: Point; name?: string; radius?: number } | undefined;
let nearbySearchArea: NearbySearchArea | undefined;
let nearbyChooser: { place: Place; trigger: HTMLButtonElement; previousQuery: string } | undefined;
let categoryViewport: ReturnType<MapView['browseViewport']> | undefined;
let categoryOrigin: Point | undefined;
let categoryFrame: symbol | undefined;
let explorePins: Place[] = [];
let routeAlongPins: Place[] = [];
let rankedResults: Place[] = [];
let resultsComplete = false;
let scrollbarTimer: number | undefined;
let mapView: MapView | undefined;
const savedLists = savedListsView({
  read: () => ({ stored: readLocal<unknown>('saved-lists', null), legacy: readLocal<unknown>('saved', []) }),
  store: (state) => storeLocal('saved-lists', state),
  panel: byId('saved-lists'),
  status: savedStatus,
  open: (place) => selectPlace(place),
  changed() {
    pushSavedPins();
    if (view === 'saved') {
      const current = selected;
      if (current && !savedLists.panelPlaces().some((place) => samePlace(place, current))) byId('saved-detail').hidden = true;
      syncResultPins();
    }
  },
});
// Places on lists shown on the map keep their list's pin at every zoom.
function pushSavedPins() {
  mapView?.setSavedPins(shownSavedPlaces(savedLists.state));
}
let hoverPreview: MapPlaceHover | undefined;
let devicePoint: Point | undefined;
let mapReadyForLocation = false;
let initialLocationPending = true;
const deviceLocationLabel = 'Your location';
const locationPermission = navigator.permissions?.query({ name: 'geolocation' }).catch(() => undefined);
let activeJourney: Journey | undefined;
let routeAlternatives: Journey[] = [];
let cyclingElevation = false;
let chooseJourney: ((journey: Journey, details?: boolean) => void) | undefined;
let returnToJourneys: (() => void) | undefined;
let detailReturnFocus: HTMLElement | undefined;
let resultsScrollBeforeDetail = 0;
let searchBeforePlace: string | undefined;
let searchClosePending = false;
let droppedPoint: Point | undefined;
let panelEdgeMotion: Animation | undefined;

function beginSearchLoading(signal?: AbortSignal) {
  const request = Symbol();
  searchLoads.add(request);
  searchLoading.hidden = false;
  const finish = () => {
    signal?.removeEventListener('abort', finish);
    searchLoads.delete(request);
    searchLoading.hidden = searchLoads.size === 0;
  };
  signal?.addEventListener('abort', finish, { once: true });
  return finish;
}

function cancelPlaceSelection() {
  shareRequest++;
  finishPlaceLoading?.();
  finishPlaceLoading = undefined;
}

function isPanelCollapsed() {
  return byId('app').hasAttribute('data-panel-collapsed');
}

function stopPanelFrameMotion() {
  if (!panelEdgeMotion) return;
  panelEdgeMotion.cancel();
  panelEdgeMotion = undefined;
  resultsPanel.inert = false;
  searchClosePending = false;
  byId('app').removeAttribute('data-panel-edge-motion');
}

function setPanelOpen(open: boolean, collapsed = false) {
  resultsPanel.hidden = !open;
  if (!open) closeNearbyChooser();
  const app = byId('app');
  const panelCollapsed = !open && collapsed;
  app.dataset.panelOpen = String(open);
  app.toggleAttribute('data-panel-collapsed', panelCollapsed);
  app.toggleAttribute('data-directions-open', open && view === 'route');
  stopPanelFrameMotion();
  const edgeLabel = open ? 'Collapse map panel' : 'Expand map panel';
  setControlLabel(panelEdgeToggle, edgeLabel);
  panelEdgeToggle.setAttribute('aria-expanded', String(open));
  panelEdgeToggle.replaceChildren(icon(open ? 'chevron-left' : 'chevron-right'));
  syncSearchPanelToggle();
  const directions = byId('tab-route');
  directions.setAttribute('aria-pressed', String(open && view === 'route'));
  syncSearchExtras();
}
function syncSearchPanelToggle() {
  const toggle = byId('panel-toggle');
  const open = !resultsPanel.hidden;
  const detail = visiblePlaceDetail();
  if (!nearbyChooser && !searchClosePending && !draftingSearch) {
    const name = detail && !hasSeparatePlacePane() ? selected?.name : undefined;
    if (name) {
      searchBeforePlace ??= searchInput.value;
      if (searchInput.value !== name) searchInput.value = name;
    } else if (searchBeforePlace !== undefined) {
      searchInput.value = searchBeforePlace;
      searchBeforePlace = undefined;
    }
  }
  const hasQuery = searchInput.value.length > 0;
  const clearDraft = draftingSearch && hasQuery;
  const hasPanelToClose = !draftingSearch && (hasFullResults() || Boolean(detail) || view === 'saved' || view === 'recents');
  const showClear = hasPanelToClose || clearDraft;
  toggle.hidden = !showClear;
  byId('tab-route').hidden = showClear;
  const label = clearDraft ? 'Clear search'
    : detail && !hasSeparatePlacePane() && !hasResultsBehindDetail() ? 'Close details'
      : hasQuery || hasFullResults() ? 'Clear search and close panel' : open ? 'Close panel' : 'Show panel';
  syncNearbySearchControl();
  syncSearchDetailBack(detail?.querySelector<HTMLButtonElement>('.detail-back'));
  if (toggle.dataset.tooltip === label && toggle.getAttribute('aria-expanded') === String(open)) return;
  setControlLabel(toggle, label);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.replaceChildren(icon(open || hasQuery ? 'x' : 'panel-left-open'));
}
function visiblePlaceDetail() {
  if (resultsPanel.hidden || view === 'route' || view === 'recents') return;
  const detail = byId(view === 'saved' ? 'saved-detail' : 'place-detail');
  if (!detail.hidden) return detail;
}
function hasSeparatePlacePane() {
  return view === 'explore' && hasFullResults() && wideBrowsePane.matches;
}
function hasResultsBehindDetail(detail = visiblePlaceDetail()) {
  return Boolean(detail && view === 'explore' && hasFullResults() && !hasSeparatePlacePane());
}
function syncSearchDetailBack(back?: HTMLButtonElement | null) {
  const detail = visiblePlaceDetail();
  const toResults = hasResultsBehindDetail(detail) && detail?.dataset.tab !== 'departures';
  const label = toResults ? 'Back to results' : back?.dataset.tooltip ?? '';
  searchDetailBack.hidden = draftingSearch || (!toResults && (!back || back.hidden));
  searchDetailBack.dataset.tooltip = label;
  searchDetailBack.setAttribute('aria-label', label || 'Back');
}
searchDetailBack.addEventListener('click', () => {
  const detail = visiblePlaceDetail();
  if (hasResultsBehindDetail(detail) && detail?.dataset.tab !== 'departures') closePlaceDetail();
  else detail?.querySelector<HTMLButtonElement>('.detail-back:not([hidden])')?.click();
});
resultsList.addEventListener('scroll', () => {
  if (hasSeparatePlacePane() && visiblePlaceDetail()) resultsScrollBeforeDetail = resultsList.scrollTop;
  showResultsScrollbar();
  updateResultsScroll(true);
}, { passive: true });
resultsScroll.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'touch' || !resultsList.contains(event.target as Node) || !hasFullResults()) return;
  const { left, right } = resultsList.getBoundingClientRect();
  const scrollbarStart = Math.min(left + resultsList.clientWidth, right - 8);
  resultsList.toggleAttribute('data-scrollbar-track', event.clientX >= scrollbarStart);
  showResultsScrollbar();
}, { passive: true });
resultsScroll.addEventListener('pointerleave', () => {
  resultsList.removeAttribute('data-scrollbar-track');
});
resultsBackToTop.addEventListener('click', () => {
  resultsList.querySelector<HTMLButtonElement>('.browse-place')?.focus({ preventScroll: true });
  resultsList.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
});
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => updateResultsScroll()).observe(resultsList);
}
wideBrowsePane.addEventListener('change', ({ matches }) => {
  if (!matches && hasResultsBehindDetail()) {
    panelContent.scrollTop = 0;
    byId('place-detail').scrollTop = 0;
  }
  syncSearchPanelToggle();
});
byId('place-detail').addEventListener('scroll', (event) => {
  const detail = event.currentTarget as HTMLElement;
  detail.toggleAttribute('data-detail-scrolled', detail.scrollTop >= 48);
}, { passive: true });
function syncResultPins() {
  const places = view === 'explore' ? explorePins : view === 'saved' ? savedLists.panelPlaces() : view === 'recents' ? recents.places() : routeAlongPins;
  mapView?.setResultPins(places.filter((place) => onMap(place.point)), view === 'explore' && activeBrowse?.category === 'food');
}
function switchView(next: View, openPanel = true) {
  if (draftingSearch) updateBrowse();
  closeNearbyChooser();
  dismissDroppedPin();
  const changed = next !== view;
  if (changed) {
    cancelInitialLocationCentering();
    cancelPlaceSelection();
    clearAreaTrail();
    pendingRouteOrigin = undefined;
    if (view === 'route' && currentRoute) {
      resetRoute();
      routeStatus.textContent = '';
    }
  }
  view = next;
  if (next !== 'route') closeRouteSuggestions();
  for (const item of views) {
    byId('view-' + item).hidden = item !== next;
  }
  // The side bar marks Saved or Recents while its panel is open, as Google's left rail does.
  for (const link of document.querySelectorAll<HTMLButtonElement>('.map-sidebar [data-view-link]')) {
    if (link.dataset.viewLink === next && (next === 'saved' || next === 'recents')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (!nearbyChooser) searchInput.placeholder = 'Search Wayline';
  if (next === 'saved') renderSaved();
  if (openPanel) setPanelOpen(true);
  if (changed) panelContent.scrollTop = 0;
  if (changed) syncSearchArea();
  if (changed && activeJourney) {
    if (next === 'route') drawJourneyOnMap();
    else mapView?.setRoute();
  }
  syncResultPins();
  syncSearchTag();
}

function rememberSearch(entry: RecentSearch) {
  const key = (item: RecentSearch) => 'query' in item ? 'query:' + normalize(item.query) : osmFeature(item.place) ?? item.place.id;
  const entryKey = key(entry);
  const matchingQuery = 'place' in entry ? 'query:' + normalize(entry.place.name) : undefined;
  recentSearches = [entry, ...recentSearches.filter((item) => {
    const itemKey = key(item);
    return itemKey !== entryKey && itemKey !== matchingQuery;
  })].slice(0, 20);
  storeLocal('recent-searches', recentSearches);
}

function selectSearchResult(place: Place) {
  const { id, name, point, kind, osm, area, address, houseNumber, street, source } = place;
  rememberSearch({ place: { id, name, point, kind, osm, area, address, houseNumber, street, source } });
  selectPlace(place);
}

/** A search that names one place opens that place instead of a list, as on Google Maps. */
function openDirectMatch(place: Place, query: string) {
  const typed = 'query:' + normalize(query);
  recentSearches = recentSearches.filter((item) => !('query' in item) || 'query:' + normalize(item.query) !== typed);
  submittedSearch = undefined;
  syncResultsMode();
  displayPlaces('', []);
  exploreStatus.textContent = '';
  searchInput.value = place.name;
  selectSearchResult(place);
}

function canShowSearchExtras() {
  return !searchExtrasDismissed && !isPanelCollapsed() && !nearbyChooser
    && (draftingSearch ? view !== 'route' : view === 'explore' && (searchClosePending || (!hasFullResults() && !visiblePlaceDetail())));
}

function focusRecentSearchInput() {
  if (!recentSearchPanel.hidden && !mapMenu.open && !about.open && !settings.open && !photoViewer.open) {
    searchInput.focus({ preventScroll: true });
  }
}

function syncSearchExtras() {
  const recentsWereHidden = recentSearchPanel.hidden;
  const visible = canShowSearchExtras();
  const showDropdown = visible && searchDropdownRequested;
  const draft = searchInput.value.trim();
  if (!draft && liveSearchMatches.childElementCount) liveSearchMatches.replaceChildren();
  if (showDropdown && !draft) renderRecentSearches();
  liveSearch.hidden = !showDropdown || !draft || !liveSearchMatches.childElementCount;
  recentSearchPanel.hidden = !showDropdown || Boolean(draft) || !recentSearches.length;
  searchDropdown.hidden = liveSearch.hidden && recentSearchPanel.hidden;
  weatherPanel.hidden = !visible;
  if (!weatherPanel.hidden) refreshAreaWeather();
  if (recentsWereHidden) focusRecentSearchInput();
}

function showSearchExtras() {
  searchExtrasDismissed = false;
  searchDropdownRequested = true;
  syncSearchExtras();
}

function dismissSearchExtras() {
  searchExtrasDismissed = true;
  searchDropdownRequested = false;
  syncSearchExtras();
}

function renderRecentSearches() {
  if (renderedRecentSearches === recentSearches) return;
  renderedRecentSearches = recentSearches;
  const entries = recentSearches.slice(0, 5);
  const rows: HTMLElement[] = entries.map((entry) => {
    const title = 'query' in entry ? entry.query : entry.place.name;
    const place = 'place' in entry ? entry.place : undefined;
    const subtitle = place && (place.address || (place.houseNumber && place.street && `${place.houseNumber} ${place.street}`) || place.area);
    const row = resultRow(icon('clock'), title, subtitle, () => {
      if (searchClosePending) closeSearchPanel();
      dismissSearchExtras();
      if ('place' in entry) {
        selectSearchResult(entry.place);
        return;
      }
      searchInput.value = entry.query;
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      byId<HTMLFormElement>('search-form').requestSubmit();
      searchInput.focus({ preventScroll: true });
    });
    const item = element('div', 'recent-search-item');
    const remove = element('button', 'icon-button recent-search-remove');
    remove.type = 'button';
    remove.title = 'Remove';
    remove.setAttribute('aria-label', `Remove ${title} from recent searches`);
    remove.append(icon('x'));
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      recentSearches = recentSearches.filter((candidate) => candidate !== entry);
      storeLocal('recent-searches', recentSearches);
      renderRecentSearches();
      syncSearchExtras();
      searchInput.focus({ preventScroll: true });
    });
    item.append(row, remove);
    return item;
  });
  // As on Google Maps, the list ends with a way into the full Recents panel.
  const more = element('button', 'text-button more-recent-searches', 'More from recent history');
  more.type = 'button';
  more.addEventListener('click', () => {
    if (searchClosePending) closeSearchPanel();
    dismissSearchExtras();
    openView('recents');
  });
  rows.push(more);
  recentSearchPanel.replaceChildren(...rows);
}

function refreshAreaWeather() {
  if (weatherPanel.hidden) return;
  const point = mapView?.browseViewport().center ?? biasPoint();
  const cell = weatherCell(point);
  if (weatherRequest?.cell === cell && weatherRequest.until > Date.now()) return;
  const request = { cell, until: Date.now() + 60_000 };
  weatherRequest = request;
  const temperature = byId('area-weather-temperature');
  const condition = byId('area-weather-condition');
  const credit = byId('area-weather-credit');
  temperature.textContent = '';
  condition.textContent = 'Loading weather…';
  credit.hidden = true;
  byId('area-weather-icon').replaceChildren(icon('cloud'));
  void areaForecast(cell).then((forecast) => {
    if (weatherRequest !== request) return;
    request.until = Date.now() + 15 * 60_000;
    temperature.textContent = forecast.temperature + '°C';
    condition.textContent = forecast.label;
    credit.hidden = false;
    byId('area-weather-icon').replaceChildren(icon(forecast.icon));
  }).catch(() => {
    if (weatherRequest === request) condition.textContent = 'Weather unavailable';
  });
}
function showTheme() {
  const root = document.documentElement;
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--panel').trim());
}
function applyTheme() {
  const next = preferredTheme();
  if (theme === next) return;
  theme = next;
  showTheme();
  mapView?.setTheme(theme);
  const elevation = byId('route-results').querySelector<HTMLElement>('.journey-elevation');
  if (activeJourney && elevation && mode() === 'BIKE') renderCyclingElevation(elevation, activeJourney);
  gallery.refreshTheme();
}
function renderSaved() {
  savedLists.render();
  const current = selected;
  if (current && !savedLists.panelPlaces().some((place) => samePlace(place, current))) byId('saved-detail').hidden = true;
}
function formatPoint(point: Point) {
  return point[1].toFixed(5) + ', ' + point[0].toFixed(5);
}
const clipboardStatus = byId('clipboard-status');
const clipboardToast = byId('clipboard-toast');
const clipboardDismiss = byId('clipboard-dismiss');
let clipboardTimer: number | undefined;
let clipboardTrigger: HTMLButtonElement | undefined;

function dismissCopyConfirmation() {
  window.clearTimeout(clipboardTimer);
  if (document.activeElement === clipboardDismiss) clipboardTrigger?.focus({ preventScroll: true });
  clipboardToast.inert = true;
  clipboardToast.removeAttribute('data-visible');
  clipboardStatus.textContent = '';
  clipboardTrigger = undefined;
}

clipboardDismiss.addEventListener('click', dismissCopyConfirmation);

async function copyToClipboard(value: string, prompt: string, trigger?: HTMLButtonElement) {
  try {
    await navigator.clipboard.writeText(value);
    const container = trigger?.closest('dialog[open]') ?? byId('app');
    if (clipboardToast.parentElement !== container) container.append(clipboardToast, clipboardStatus);
    window.clearTimeout(clipboardTimer);
    clipboardTrigger = trigger;
    clipboardToast.inert = false;
    clipboardToast.setAttribute('data-visible', '');
    clipboardStatus.textContent = 'Copied to clipboard';
    clipboardTimer = window.setTimeout(dismissCopyConfirmation, 3000);
  } catch {
    window.prompt(prompt, value);
  }
}

const shareDialog = byId<HTMLDialogElement>('share-dialog');
const shareDialogTitle = byId('share-dialog-title');
const shareDialogSubtitle = byId('share-dialog-subtitle');
const shareTabLink = byId<HTMLButtonElement>('share-tab-link');
const shareTabEmbed = byId<HTMLButtonElement>('share-tab-embed');
const sharePanelLink = byId('share-panel-link');
const sharePanelEmbed = byId('share-panel-embed');
const shareLinkInput = byId<HTMLInputElement>('share-link-input');
const shareLinkCopy = byId<HTMLButtonElement>('share-link-copy');
const embedSizeSelect = byId<HTMLSelectElement>('embed-size');
const embedCustomSizes = byId('embed-custom-sizes');
const embedCustomWidth = byId<HTMLInputElement>('embed-custom-width');
const embedCustomHeight = byId<HTMLInputElement>('embed-custom-height');
const embedHtmlInput = byId<HTMLInputElement>('embed-html-input');
const embedHtmlCopy = byId<HTMLButtonElement>('embed-html-copy');
const embedPreviewFrame = byId<HTMLIFrameElement>('embed-preview-frame');
let currentShare: { url: string; embedUrl: string; title: string } | undefined;
let shareReturnFocus: HTMLElement | undefined;

function selectedEmbedSize() {
  const choice = embedSizeSelect.value;
  if (choice !== 'custom' && choice in embedPresets) {
    const preset = embedPresets[choice as EmbedPreset];
    return { width: preset.width, height: preset.height, custom: false };
  }
  return {
    width: clampEmbedSize(Number(embedCustomWidth.value), embedPresets.medium.width),
    height: clampEmbedSize(Number(embedCustomHeight.value), embedPresets.medium.height),
    custom: true,
  };
}

function updateEmbedCode() {
  if (!currentShare) return;
  const { width, height, custom } = selectedEmbedSize();
  embedCustomSizes.hidden = !custom;
  embedHtmlInput.value = embedIframeHtml(currentShare.embedUrl, {
    width,
    height,
    title: currentShare.title,
  });
}

function selectShareTab(tab: 'link' | 'embed') {
  const isEmbed = tab === 'embed';
  shareTabLink.setAttribute('aria-selected', String(!isEmbed));
  shareTabEmbed.setAttribute('aria-selected', String(isEmbed));
  sharePanelLink.hidden = isEmbed;
  sharePanelEmbed.hidden = !isEmbed;
  if (isEmbed && currentShare) {
    updateEmbedCode();
    if (embedPreviewFrame.src !== currentShare.embedUrl) embedPreviewFrame.src = currentShare.embedUrl;
  }
}

shareTabLink.addEventListener('click', () => selectShareTab('link'));
shareTabEmbed.addEventListener('click', () => selectShareTab('embed'));
for (const tabButton of [shareTabLink, shareTabEmbed]) {
  tabButton.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const target = tabButton === shareTabLink ? 'embed' : 'link';
    selectShareTab(target);
    (target === 'embed' ? shareTabEmbed : shareTabLink).focus();
  });
}
embedSizeSelect.addEventListener('change', updateEmbedCode);
embedCustomWidth.addEventListener('input', updateEmbedCode);
embedCustomHeight.addEventListener('input', updateEmbedCode);
shareLinkCopy.addEventListener('click', () => {
  if (currentShare) void copyToClipboard(currentShare.url, 'Copy this map link', shareLinkCopy);
});
embedHtmlCopy.addEventListener('click', () => {
  updateEmbedCode();
  void copyToClipboard(embedHtmlInput.value, 'Copy this embed HTML', embedHtmlCopy);
});
shareDialog.addEventListener('click', (event) => {
  if (event.target === shareDialog) shareDialog.close();
});
shareDialog.addEventListener('close', () => {
  if (clipboardToast.parentElement === shareDialog) {
    dismissCopyConfirmation();
    byId('app').append(clipboardToast, clipboardStatus);
  }
  embedPreviewFrame.removeAttribute('src');
  if (shareReturnFocus?.isConnected) shareReturnFocus.focus({ preventScroll: true });
  else focusRecentSearchInput();
  shareReturnFocus = undefined;
});

function openShareDialog(options: {
  title: string;
  subtitle?: string;
  url: string;
  trigger?: HTMLElement;
  initialTab?: 'link' | 'embed';
}) {
  const embedUrl = embedUrlFromAppUrl(options.url);
  currentShare = { url: options.url, embedUrl, title: options.title };
  shareReturnFocus = options.trigger;
  shareDialogTitle.textContent = options.title;
  shareDialogSubtitle.textContent = options.subtitle ?? '';
  shareDialogSubtitle.hidden = !options.subtitle;
  shareLinkInput.value = options.url;
  updateEmbedCode();
  selectShareTab(options.initialTab ?? 'link');
  shareDialog.showModal();
  if ((options.initialTab ?? 'link') === 'link') shareLinkCopy.focus({ preventScroll: true });
}

function viewLink() {
  const url = new URL(location.href);
  url.search = '';
  if (mapView) {
    const { center, zoom } = mapView.browseViewport();
    url.hash = mapHash(center, zoom);
  }
  return url.href;
}

function shareView(trigger?: HTMLElement) {
  openShareDialog({ title: 'Share or embed map', url: viewLink(), trigger });
}

function placeLink(place: Place) {
  const url = new URL(location.href);
  url.search = '';
  const [lon, lat] = place.point;
  const params = new URLSearchParams({ pin: lat.toFixed(6) + ',' + lon.toFixed(6) });
  const reference = placeReference(place);
  if (reference) params.set('place', reference);
  url.hash = params.toString();
  return url.href;
}
function share(place: Place, button?: HTMLButtonElement) {
  openShareDialog({
    title: place.name === 'Dropped pin' ? formatPoint(place.point) : place.name,
    subtitle: place.address || (place.name !== 'Dropped pin' ? kindLabel(place) : undefined),
    url: placeLink(place),
    trigger: button,
  });
}
/** A link that opens these directions again: the same stops, mode, trip time and route options. */
function directionsLink() {
  const sides = routeSides();
  if (!sides.every((side) => endpoints[side])) return;
  const stops: LinkStop[] = sides.map((side) => {
    const place = endpoints[side]!;
    if (isDeviceEndpoint(place)) return { here: true };
    const name = place.kind === 'Coordinates' && place.name === 'Dropped pin' ? undefined : place.name;
    return { point: place.point, reference: placeReference(place), name };
  });
  const form = new FormData(routeForm);
  const timing = routeTiming.value;
  const link: RouteLink = {
    stops,
    mode: mode(),
    ...((timing === 'depart' || timing === 'arrive') && routeDate.value ? { timing: { kind: timing, at: routeDate.value } } : {}),
    avoid: parseDriveAvoid(form.getAll('drive-avoid')),
    preference: String(form.get('route-preference') ?? ''),
  };
  const url = new URL(location.href);
  url.search = '';
  url.hash = routeLinkHash(link);
  return url.href;
}
function shareDirections(button: HTMLButtonElement) {
  const link = directionsLink();
  if (!link) return;
  const fromName = routeInputs.from.value.trim() || endpoints.from?.name || 'Start';
  const toSide = routeStops.at(-1)!;
  const toName = routeInputs[toSide].value.trim() || endpoints[toSide]?.name || 'Destination';
  openShareDialog({
    title: 'Share directions',
    subtitle: `${fromName} → ${toName}`,
    url: link,
    trigger: button,
  });
}

function focusMap() {
  const map = byId('map');
  (map.querySelector<HTMLElement>('.maplibregl-canvas') ?? map).focus({ preventScroll: true });
}

function dismissDroppedPin(restoreFocus = false) {
  if (droppedPin.hidden) return;
  const wasFocused = droppedPin.contains(document.activeElement);
  droppedPin.hidden = true;
  addressLookup?.abort();
  addressLookup = undefined;
  mapView?.clearMark();
  if (restoreFocus && wasFocused) focusMap();
}

/** The map and app hooks the place editor needs. The editor itself loads only when someone uses it. */
function placeEditorHooks(): EditorHooks {
  return {
    map: () => {
      const map = mapView;
      return map && {
        viewport: () => map.browseViewport(),
        focus: (point, keepMarker) => {
          map.mark(point, true);
          if (!keepMarker) map.clearMark();
        },
        clearMarker: () => map.clearMark(),
        zoomIn: () => map.zoomIn(),
        onMoveEnd: (callback) => map.onMoveEnd(callback),
      };
    },
    openFeature: (feature, point, name) => {
      void findPlaceByReference(feature).catch(() => undefined).then((match) => selectPlace(match
        ?? { id: 'osm:' + feature, osm: feature, name: name ?? 'Place', point, kind: '' }));
    },
    beforeStart: () => {
      if (mapMenu.open) closeMapMenu();
      dismissDroppedPin();
    },
  };
}

function addMissingPlace(near?: Point) {
  void import('./place-editor').then(({ startAddPlace }) => startAddPlace(placeEditorHooks(), near));
}

onMovePlace((place, feature) => {
  void import('./place-editor').then(({ startMovePlace }) => startMovePlace(placeEditorHooks(),
    { feature, name: place.name, point: place.point }));
});

function showDroppedPin(place: Place, fly: boolean) {
  stopMeasuring();
  cancelPlaceSelection();
  clearAreaTrail();
  dismissDroppedPin();
  if (view !== 'explore') switchView('explore', !isPanelCollapsed());
  selected = undefined;
  byId('place-detail').hidden = true;
  syncBrowseSelection();
  if (!hasFullResults() && !isPanelCollapsed()) closeSearchPanel();
  else syncSearchPanelToggle();
  const areaButton = byId<HTMLButtonElement>('dropped-pin-area');
  areaButton.textContent = 'Dropped pin';
  areaButton.disabled = true;
  areaButton.onclick = null;
  const address = byId('dropped-pin-address');
  address.textContent = '';
  address.hidden = true;
  byId('dropped-pin-coordinates').textContent = formatPoint(place.point);
  const directions = action('', 'corner-up-right', () => directionsTo(place), 'dropped-pin-directions');
  directions.setAttribute('aria-label', 'Directions to dropped pin');
  directions.dataset.tooltip = 'Directions';
  const copy = action('', 'share-2', () => { void share(place, copy); });
  copy.setAttribute('aria-label', 'Share dropped pin');
  copy.dataset.tooltip = 'Share';
  const add = addPlacesEnabled ? action('', 'map-pin-plus', () => addMissingPlace(place.point)) : undefined;
  add?.setAttribute('aria-label', 'Add a missing place here');
  if (add) add.dataset.tooltip = 'Add a missing place';
  droppedPin.querySelector('.dropped-pin-actions')!.replaceChildren(directions, ...(add ? [add] : []), copy);
  droppedPoint = place.point;
  droppedPin.hidden = false;
  mapView?.mark(place.point, fly);
  if (fly) byId('dropped-pin-title').focus({ preventScroll: true });
  const lookup = new AbortController();
  addressLookup = lookup;
  void areaAt(place.point).then((area) => {
    if (!area || lookup.signal.aborted) return;
    areaButton.textContent = area.properties.place.name;
    areaButton.disabled = false;
    areaButton.onclick = () => selectPlace(area.properties.place, true, area);
  });
  void nearbyAddress(place.point, lookup.signal).then((match) => {
    if (!match || lookup.signal.aborted) return;
    address.textContent = 'Near ' + match;
    address.hidden = false;
  }).catch(() => {});
}

// The map's right-click menu (long press on touch screens), with the same items as Google Maps' menu.
const measurePanel = byId('measure-panel');
const printSheet = byId('print-sheet');
let measurePoints: Point[] = [];
let measureClosed = false;
const contextMenu = createContextMenu(byId('map').parentElement!, (restoreFocus) => { if (restoreFocus) focusMap(); });
const coarsePointer = matchMedia('(pointer: coarse)');

const measureEdit: MeasureEdit = {
  move(index, point) {
    measurePoints = measurePoints.map((current, i) => i === index ? point : current);
    drawMeasure();
  },
  remove(index) {
    measurePoints = measurePoints.filter((_, i) => i !== index);
    if (measurePoints.length < 3) measureClosed = false;
    if (measurePoints.length) drawMeasure();
    else stopMeasuring(true);
  },
  close() {
    if (measurePoints.length < 3) return;
    measureClosed = true;
    drawMeasure();
  },
};
function drawMeasure() {
  const closed = measureClosed && measurePoints.length >= 3;
  const total = pathLength(measurePoints, closed);
  const label = measurePoints.length > 1 ? formatShortMeasuredDistance(total) : undefined;
  mapView?.setMeasure(measurePoints, measureEdit, { closed, label });
  const areaEl = byId('measure-area');
  if (closed) {
    areaEl.textContent = 'Total area: ' + formatMeasuredArea(polygonArea(measurePoints));
    areaEl.hidden = false;
  } else {
    areaEl.textContent = '';
    areaEl.hidden = true;
  }
  byId('measure-total').textContent = 'Total distance: ' + formatMeasuredDistance(total);
}
function startMeasuring(point?: Point) {
  dismissDroppedPin();
  measurePoints = point ? [point] : [];
  measureClosed = false;
  byId('measure-hint').textContent = (coarsePointer.matches ? 'Tap' : 'Click') + ' on the map to add to your path';
  measurePanel.hidden = false;
  drawMeasure();
}
function stopMeasuring(restoreFocus = false) {
  if (measurePanel.hidden) return;
  const wasFocused = measurePanel.contains(document.activeElement);
  measurePanel.hidden = true;
  measurePoints = [];
  measureClosed = false;
  byId('measure-area').hidden = true;
  mapView?.setMeasure([]);
  if (restoreFocus || wasFocused) focusMap();
}
byId('measure-close').addEventListener('click', () => stopMeasuring(true));
const recents = setupRecents({
  open: (place) => void selectPlace(place),
  search: (query) => {
    searchInput.value = query;
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    byId<HTMLFormElement>('search-form').requestSubmit();
  },
  directions: (places) => directionsThrough(places),
  copyLinks: (places, button) => void copyToClipboard(places.length === 1 ? placeLink(places[0])
    : places.map((place) => place.name + '\n' + placeLink(place)).join('\n\n'), 'Copy these map links', button),
  changed: () => { if (view === 'recents') syncResultPins(); },
});

/** The words a list of results came from, for the search tag. */
function searchTagText() {
  if (submittedSearch) return submittedSearch;
  const typed = (searchBeforePlace ?? searchInput.value).trim();
  if (typed) return typed;
  return activeBrowse ? browseText(activeBrowse) || 'Places' : '';
}

/** Is the side panel showing something other than the results, such as Saved or Recents? */
function resultsSetAside() {
  return Boolean(activeBrowse || submittedSearch) && !draftingSearch && (view === 'saved' || view === 'recents');
}

/**
 * Like Google Maps, a list of results that the side panel has set aside for Saved or Recents shrinks to a tag at the top
 * of the map, and pressing the tag brings the list back. A search that opened one place directly has no list, so no tag.
 */
function syncSearchTag() {
  const searchTag = byId<HTMLButtonElement>('search-tag');
  const show = resultsSetAside();
  const text = show ? searchTagText() : '';
  searchTag.hidden = !text;
  byId('app').toggleAttribute('data-search-tag', !searchTag.hidden);
  if (text && searchTag.lastChild?.textContent !== text) {
    searchTag.replaceChildren(icon('search'), element('span', 'search-tag-text', text));
    setControlLabel(searchTag, 'Show results for ' + text);
  }
}
byId('search-tag').addEventListener('click', () => {
  if (view !== 'explore' || resultsPanel.hidden) switchView('explore');
  syncSearchTag();
  syncResultPins();
  resultsList.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
});
const mapLayers = setupMapLayers({
  map: () => mapView,
  origin: () => selected && !selected.id.startsWith('pin:') && !byId('place-detail').hidden
    ? { point: selected.point, label: 'the selected place' }
    : devicePoint && { point: devicePoint, label: 'your location' },
  startMeasuring: () => startMeasuring(),
  stopMeasuring: () => stopMeasuring(),
});

function clearRouteStops() {
  for (const side of routeSides()) {
    delete endpoints[side];
    routeInputs[side].value = '';
  }
}
/** Google's "Directions from here": this spot becomes the start, and any destination already chosen stays. */
function directionsFrom(place: Place) {
  pendingRouteOrigin = undefined;
  if (view !== 'route') clearRouteStops();
  resetRoute();
  routeStatus.textContent = '';
  switchView('route');
  setEndpoint('from', place);
  if (planSelectedEndpoints()) return;
  const next = routeSides().find((side) => !routeInputs[side].value.trim());
  routeInputs[next ?? 'from'].focus();
}
/**
 * Directions through places picked in Recents, as Google's Recents does: one place is a trip from where you are,
 * and several make a trip from the first through the rest in the order they were picked.
 */
function directionsThrough(places: Place[]) {
  if (places.length === 1) {
    void openDirections(places[0]);
    return;
  }
  const [start, ...stops] = places.slice(0, maxDestinations + 1);
  // Transit plans one destination, so several stops are driven, as on Google Maps.
  if (stops.length > 1 && mode() === 'TRANSIT') routeForm.querySelector<HTMLInputElement>('input[name="mode"][value="CAR"]')!.checked = true;
  pendingRouteOrigin = undefined;
  resetRoute();
  routeStatus.textContent = '';
  switchView('route');
  setRouteStopCount(stops.length);
  setEndpoint('from', start);
  stops.forEach((place, index) => setEndpoint(routeStops[index], place));
  editRouteStops();
  planSelectedEndpoints();
}
/** Google's "Directions to here": with directions already open, the start stays; otherwise it starts where you are. */
function directionsToHere(place: Place) {
  if (view !== 'route' || !routeInputs.from.value.trim()) {
    void openDirections(place);
    return;
  }
  resetRoute();
  routeStatus.textContent = '';
  setEndpoint(routeStops.at(-1)!, place);
  if (planSelectedEndpoints()) return;
  const next = routeSides().find((side) => !routeInputs[side].value.trim());
  if (next) routeInputs[next].focus();
}

/** Google's "Search nearby": the search box searches around this spot, with categories to pick from. */
function searchNearbySpot(place: Place) {
  dismissDroppedPin();
  if (view !== 'explore') switchView('explore');
  if (isPanelCollapsed()) setPanelOpen(true);
  closeNearbyChooser();
  // The chooser normally belongs to a place page's Nearby button; here the search box stands in for it.
  openNearbyChooser(place, document.createElement('button'));
  searchInput.focus({ preventScroll: true });
}

/** Google's "Add a missing place": the guided editor where it is on, otherwise OpenStreetMap's editor at this spot. */
/**
 * Opens the full map editor where the map is now, or at a point. It loads only when first used.
 * #edit in the address opens it too, and #edit=zoom/latitude/longitude opens it at a spot.
 */
function openMapEditor(at?: Point, zoom?: number) {
  const map = mapView;
  if (!fullEditorEnabled || !map) return;
  hoverPreview?.hide();
  const viewport = map.browseViewport();
  const center = at ?? viewport.center;
  void import('./editor/editor').then(({ openEditor }) => openEditor({
    center, zoom: zoom ?? Math.max(viewport.zoom, at ? 18 : 17), theme,
    onClose: (closed) => {
      if (new URLSearchParams(location.hash.slice(1)).has('edit')) history.replaceState(history.state, '', location.pathname + location.search);
      map.centerOn(closed.center);
      focusMap();
    },
  })).catch((error: unknown) => {
    console.error('Wayline could not open the map editor', error);
    showMapStatus('The map editor could not open. Reload the page and try again.');
  });
}

function openEditorFromAddress() {
  const value = new URLSearchParams(location.hash.slice(1)).get('edit');
  if (value === null) return;
  const [zoom, lat, lon] = value.split('/').map(Number);
  const spot = Number.isFinite(lat) && Number.isFinite(lon) && value.includes('/') ? [lon, lat] as Point : undefined;
  openMapEditor(spot, spot && Number.isFinite(zoom) ? zoom : undefined);
}

function addMissingPlaceAt(point: Point) {
  if (addPlacesEnabled) { addMissingPlace(point); return; }
  window.open(`${osmWebsite}/edit#map=19/${point[1].toFixed(6)}/${point[0].toFixed(6)}`, '_blank', 'noopener');
}

/** Google's "Report a data problem": a note about the place under the pointer, or about the spot itself. */
function reportProblem(point: Point, place?: Place) {
  if (place && contributionsEnabled && osmFeature(place)) openContribution(place, 'note');
  else reportProblemAt(point);
}

/** Google's "Print": prints the map as it looks now, without the panels around it. */
async function printMap() {
  const picture = await mapView?.snapshot().catch(() => undefined);
  const image = byId<HTMLImageElement>('print-map');
  if (picture) {
    image.src = picture;
    await image.decode().catch(() => undefined);
  }
  byId('print-center').textContent = formatCoordinates(mapView?.center() ?? [region.center[0], region.center[1]]);
  document.documentElement.toggleAttribute('data-print-picture', Boolean(picture));
  printSheet.hidden = false;
  window.print();
}
window.addEventListener('afterprint', () => {
  printSheet.hidden = true;
  document.documentElement.removeAttribute('data-print-picture');
  byId<HTMLImageElement>('print-map').removeAttribute('src');
});

function openMapContextMenu(x: number, y: number, keyboard: boolean) {
  const map = mapView;
  if (!map || document.documentElement.classList.contains('navigating')) return;
  hoverPreview?.hide();
  const point = map.pointAt(x, y);
  const place = map.placeAt(x, y);
  const spot = place ?? pin(point);
  const coordinates = formatCoordinates(point);
  const items = mapMenuItems(point, coordinates, spot, place, {
    copyCoordinates: (text) => { void copyToClipboard(text, 'Copy these coordinates', document.createElement('button')); },
    share,
    directionsFrom,
    directionsTo: directionsToHere,
    whatsHere: (at, under) => {
      stopMeasuring();
      if (under) clickMap(under.point, under);
      else showDroppedPin(pin(at), false);
    },
    searchNearby: (at) => searchNearbySpot(place ? at : pin(point, 'this spot')),
    print: () => { void printMap(); },
    addPlace: addMissingPlaceAt,
    ...(fullEditorEnabled ? { editMap: (at: Point) => openMapEditor(at) } : {}),
    reportProblem,
    measure: measurePanel.hidden
      ? { start: (at: Point) => startMeasuring(at) }
      : {
          extend: (at: Point) => { measureClosed = false; measurePoints = [...measurePoints, at]; drawMeasure(); },
          clear: () => stopMeasuring(true),
        },
  });
  const { left, top } = byId('map').getBoundingClientRect();
  contextMenu.open(items, { clientX: left + x, clientY: top + y }, keyboard);
}

function addDetailRow(list: HTMLElement, glyph: string, label: string | HTMLElement) {
  const row = element('li', 'detail-info-row');
  const item = typeof label === 'string' ? element('span', '', label) : label;
  row.append(icon(glyph), item);
  list.append(row);
  return row;
}

function addCopyDetailRow(list: HTMLElement, glyph: string, label: string, text: string, value = text) {
  const row = element('li', 'detail-info-row detail-copy-row detail-copy-' + glyph);
  const copy = element('button', 'detail-copy-button');
  copy.type = 'button';
  const prompt = 'Copy ' + label.toLowerCase();
  copy.dataset.tooltip = prompt;
  copy.dataset.tooltipAlign = 'start';
  copy.setAttribute('aria-label', prompt + ': ' + text);
  const copyIcon = element('span', 'detail-copy-icon');
  copyIcon.append(icon('copy'));
  copy.append(icon(glyph), element('span', '', text), copyIcon);
  copy.addEventListener('click', () => {
    void copyToClipboard(value, prompt, copy);
  });
  row.append(copy);
  list.append(row);
}

function addWebsiteRow(list: HTMLElement, website: URL) {
  const row = element('li', 'detail-info-row detail-copy-row detail-website');
  const link = externalLink('', website.href);
  link.className = 'detail-website-link';
  link.dataset.tooltip = 'Open website';
  link.dataset.tooltipAlign = 'start';
  const outbound = icon('external-link');
  outbound.classList.add('detail-website-outbound');
  link.append(icon('globe'), element('span', '', website.hostname.replace(/^www\./, '')), outbound);
  const copy = action('', 'copy', () => { void copyToClipboard(website.href, 'Copy website link', copy); }, 'detail-website-copy');
  copy.setAttribute('aria-label', 'Copy website link');
  copy.dataset.tooltip = 'Copy website link';
  row.append(link, copy);
  list.append(row);
}

/** The place's clock for opening hours, kept on the element so a clock-format change can redraw it. */
const hoursZone = (point: Point) => timeZoneAt(point) ?? '-';
const zoneFromData = (value = '-') => value === '-' ? null : value;

function openingHoursLabel(value: string, point: Point, now = new Date()) {
  const zone = hoursZone(point);
  const status = placeHours(value, now, clock24h, zoneFromData(zone));
  if (!status) return;
  const label = element('span');
  label.dataset.openingStatus = value;
  label.dataset.hoursZone = zone;
  renderHoursStatus(label, status);
  return label;
}

/** What Suggest new hours does under a place's hours, kept beside the element so a redraw keeps it. */
const hoursSuggestions = new WeakMap<HTMLElement, () => void>();
/** The server's word on whether a place is open, for hours Wayline can't read itself, kept for redraws. */
const serverHours = new WeakMap<HTMLElement, ServerOpenState>();

function renderHoursSchedule(hours: HTMLDetailsElement, value: string) {
  const summary = element('summary');
  const current = placeHours(value, new Date(), clock24h, zoneFromData(hours.dataset.hoursZone));
  hours.replaceChildren();
  if (current) {
    const label = element('span');
    renderHoursStatus(label, current);
    summary.append(label);
    hours.append(summary);
    // A place closed for now with no hours to come shows only that it's closed.
    if (current.schedule.length) {
      const schedule = element('dl', 'detail-schedule');
      for (const day of current.schedule) {
        const row = element('div', day.current ? 'current-day' : '');
        row.append(element('dt', '', day.day), element('dd', '', day.hours));
        schedule.append(row);
      }
      hours.append(schedule);
    }
  } else {
    // Hours too complex to read here, such as ones for public holidays, still say whether the
    // place is open when the server has worked it out.
    const server = serverHours.get(hours);
    const status = server && serverHoursStatus(server, new Date(), clock24h, zoneFromData(hours.dataset.hoursZone));
    const label = element('span');
    if (status) renderHoursStatus(label, status);
    else label.textContent = 'Opening hours';
    summary.append(label);
    const schedule = value.includes('"') ? value : value.replace(/;\s*/g, '\n');
    hours.append(summary, element('p', '', schedule));
  }
  const suggest = hoursSuggestions.get(hours);
  if (!current || current.schedule.length || suggest) summary.append(icon('chevron-down'));
  if (suggest) {
    const link = element('button', 'hours-suggest', 'Suggest new hours');
    link.type = 'button';
    link.addEventListener('click', suggest);
    hours.append(link);
  }
}

const isTemporarilyClosed = (place: Pick<Place, 'openingHours' | 'point'>) => Boolean(place.openingHours
  && placeHours(place.openingHours, new Date(), clock24h, zoneFromData(hoursZone(place.point)))?.temporarilyClosed);

function addHoursRow(list: HTMLElement, value: string, place: Place) {
  if (value.trim() === '24/7') {
    addDetailRow(list, 'clock', element('span', 'hours-open', 'Open 24 hours'));
    return;
  }
  const hours = element('details', 'detail-hours');
  hours.dataset.openingHours = value;
  hours.dataset.hoursZone = hoursZone(place.point);
  if (contributionsEnabled && osmFeature(place)) {
    hoursSuggestions.set(hours, () => openContribution(place, 'edit', '', 'opening_hours'));
  }
  renderHoursSchedule(hours, value);
  if (!placeHours(value, new Date(), clock24h, zoneFromData(hours.dataset.hoursZone))) {
    void serverOpenState(place).then((state) => {
      if (!state || !hours.isConnected) return;
      serverHours.set(hours, state);
      renderHoursSchedule(hours, value);
    });
  }
  const closed = isTemporarilyClosed(place);
  addDetailRow(list, closed ? 'triangle-alert' : 'clock', hours).classList.toggle('detail-closed-row', closed);
}

function* phoneNumbers(value: string) {
  for (const entry of value.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const phone = entry.trim();
    if (!phone) continue;
    const match = /^([+\d\s().-]+?)(?:\s*(?:x|ext\.?)\s*(\d+))?(?:\s*"([^"]+)")?$/i.exec(phone);
    if (!match) {
      yield { text: phone, number: phone };
      continue;
    }
    const [, number, extension, description] = match;
    const dial = number.replace(/[^\d+]/g, '');
    const local = /^(?:\+?1)?(\d{3})(\d{3})(\d{4})$/.exec(dial);
    const label = local ? `(${local[1]}) ${local[2]}-${local[3]}` : number.trim();
    const numberToCopy = label + (extension ? ' ext. ' + extension : '');
    const text = numberToCopy + (description ? ' (' + description + ')' : '');
    yield { text, number: numberToCopy };
  }
}

function addPhoneRows(list: HTMLElement, value: string) {
  for (const { text, number } of phoneNumbers(value)) {
    addCopyDetailRow(list, 'phone', 'Phone number', text, number);
  }
}

/** How long a place page waits for a Commons photo before it opens without one; a later photo still becomes the cover. */
const coverPhotoWaitMs = 1200;

function renderPlaceCover(heading: HTMLElement, place: Place, photos: PlacePhoto[]) {
  // A photo found after the page opened takes the place of the placeholder.
  if (photos.length) heading.parentElement?.querySelector(':scope > .detail-cover-placeholder')?.remove();
  function showPlaceholder() {
    if (isBusiness(place)) {
      const placeholder = element('div', 'detail-cover-placeholder');
      placeholder.setAttribute('aria-hidden', 'true');
      // The cover shows the same sign as the place's pin and category line.
      placeholder.append(poiIcon(place));
      heading.before(placeholder);
    }
  }
  if (!photos.length) {
    showPlaceholder();
    return;
  }
  const image = new Image();
  image.alt = place.name;
  image.decoding = 'async';
  setPlacePhoto(image, photos[0]);
  const preview = element('button', 'detail-photo');
  preview.type = 'button';
  preview.disabled = true;
  preview.addEventListener('click', () => gallery.open(place, photos, preview));
  preview.setAttribute('aria-label', 'See photos of ' + place.name);
  preview.setAttribute('aria-haspopup', 'dialog');
  preview.setAttribute('aria-controls', 'photo-viewer');
  const prompt = element('span', 'detail-photo-prompt');
  prompt.append(icon('images'), 'See photos');
  preview.append(image, prompt);
  heading.before(preview);
  void image.decode().then(() => {
    image.dataset.loaded = '';
    preview.disabled = false;
  }, () => {
    preview.remove();
    showPlaceholder();
  });
}

const descriptionSentences = new Intl.Segmenter('en', { granularity: 'sentence' });

function descriptionPreview(description: string) {
  const [first] = descriptionSentences.segment(description.replace(/\s+/g, ' '));
  const sentence = first.segment.trim();
  const limit = 125;
  if (sentence.length <= limit) return sentence;
  return sentence.slice(0, limit - 1).replace(/\s+\S*$/, '').trimEnd() + '…';
}

function renderPlaceDescription(preview: HTMLElement, full: HTMLElement, place: Place, overview: PlaceOverview | undefined, readMore: () => void) {
  let description = place.description?.trim();
  let credit: HTMLElement | undefined;
  if (!description) {
    if (!overview) return;
    const url = websiteUrl(overview.url);
    const hosts = { Wikidata: 'www.wikidata.org', Wikipedia: 'en.wikipedia.org', Wikivoyage: 'en.wikivoyage.org' };
    if (url?.protocol !== 'https:' || url.hostname !== hosts[overview.project] || !url.pathname.startsWith('/wiki/')) return;
    const structuredData = overview.project === 'Wikidata';
    const license = structuredData
      ? externalLink('CC0', 'https://creativecommons.org/publicdomain/zero/1.0/')
      : externalLink('CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/');
    credit = element('p', 'detail-description-credit');
    credit.append(structuredData ? 'From ' : 'Excerpt from ', externalLink(overview.project, url.href), ' · ', license);
    description = overview.text?.trim();
  }
  if (!description) return;
  full.append(element('p', 'detail-description-text', description));
  if (credit) full.append(credit);
  full.hidden = false;
  const button = action('', 'chevron-right', readMore, 'detail-read-more');
  button.setAttribute('aria-label', 'Read more');
  button.setAttribute('aria-controls', full.id);
  preview.append(element('p', '', descriptionPreview(description)), button);
  preview.hidden = false;
}

const detailTabLabels = { overview: 'Overview', reviews: 'Reviews', about: 'About' } as const;
type DetailTab = keyof typeof detailTabLabels;
const detailTabNames = Object.keys(detailTabLabels) as DetailTab[];

function placeDetailTabs(detail: HTMLElement, panels: Record<DetailTab, HTMLElement>, departuresPanel?: HTMLElement, origin?: Place) {
  const { id } = detail;
  let boardTrigger: HTMLButtonElement | undefined;
  const back = action('', 'arrow-left', () => {
    if (origin && current !== 'departures') {
      selectPlace(origin);
      return;
    }
    select('overview');
    if (boardTrigger) {
      boardTrigger.focus();
      boardTrigger = undefined;
    } else focusTab();
  }, 'icon-button detail-back');
  const tabList = element('div', 'detail-tabs');
  tabList.setAttribute('role', 'tablist');
  tabList.setAttribute('aria-label', 'Place details');
  const tabs = detailTabNames.map((name) => {
    const button = element('button');
    button.append(element('span', '', detailTabLabels[name]));
    const panel = panels[name];
    button.id = id + '-tab-' + name;
    button.type = 'button';
    button.setAttribute('role', 'tab');
    panel.id = id + '-panel-' + name;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', button.id);
    panel.tabIndex = 0;
    button.setAttribute('aria-controls', panel.id);
    button.addEventListener('click', () => select(name));
    tabList.append(button);
    return button;
  });
  let current: DetailTab | 'departures' = 'overview';
  function select(name: DetailTab | 'departures') {
    const changed = name !== current;
    current = name;
    detail.dataset.tab = name;
    back.hidden = name === 'overview' && !origin;
    back.dataset.tooltip = origin && name !== 'departures' ? 'Back to ' + origin.name : 'Back to overview';
    back.setAttribute('aria-label', back.dataset.tooltip);
    if (visiblePlaceDetail() === detail) syncSearchDetailBack(back);
    tabList.hidden = name === 'departures';
    if (departuresPanel) departuresPanel.hidden = name !== 'departures';
    detailTabNames.forEach((tab, index) => {
      const active = tab === name;
      tabs[index].setAttribute('aria-selected', String(active));
      tabs[index].tabIndex = active ? 0 : -1;
      panels[tab].hidden = !active;
    });
    if (changed) {
      panelContent.scrollTop = 0;
      detail.scrollTop = 0;
    }
  }
  function focusTab() {
    if (current === 'departures') (hasSeparatePlacePane() ? back : searchDetailBack).focus();
    else tabs[detailTabNames.indexOf(current)].focus();
  }
  tabList.addEventListener('keydown', (event) => {
    if (current === 'departures') return;
    const key = event.key;
    const index = detailTabNames.indexOf(current);
    const last = detailTabNames.length - 1;
    const next = key === 'Home' ? 0 : key === 'End' ? last
      : key === 'ArrowLeft' ? (index + last) % detailTabNames.length
        : key === 'ArrowRight' ? (index + 1) % detailTabNames.length : undefined;
    if (next === undefined) return;
    event.preventDefault();
    select(detailTabNames[next]);
    focusTab();
  });
  select(current);
  return { tabList, back, select, focusTab, openBoard: (trigger: HTMLButtonElement) => {
    boardTrigger = trigger;
    select('departures');
    focusTab();
  } };
}

/** The signed-in Wayline account: null when signed out, undefined when this server has no accounts. */
let reviewAccount: WaylineAccount | null | undefined;

/**
 * The form for writing a review of a place, or changing one of the account's own. It signs the review in this browser
 * with the account's review key and sends it straight to Mangrove.
 */
function reviewForm(place: Place, account: WaylineAccount, done: (posted: boolean) => void,
  existing?: { review: Review; key: AccountReviewKey }) {
  const nickname = accountName(account);
  const form = element('form', 'detail-review-form');
  const stars = element('fieldset', 'detail-review-form-stars');
  stars.append(element('legend', '', existing ? 'Your rating' : 'Rate ' + place.name));
  const current = existing?.review.rating === undefined ? 0 : Math.min(5, Math.max(1, Math.round(existing.review.rating / 20)));
  for (let value = 1; value <= 5; value++) {
    const label = element('label');
    const input = element('input');
    input.type = 'radio';
    input.name = 'stars';
    input.value = String(value);
    input.required = true;
    input.checked = value === current;
    input.setAttribute('aria-label', `${value} ${value === 1 ? 'star' : 'stars'}`);
    label.append(input, icon('star'));
    stars.append(label);
  }
  const opinionLabel = element('label', 'detail-review-form-opinion', 'Your review (optional)');
  const opinion = element('textarea');
  opinion.name = 'opinion';
  opinion.maxLength = maximumOpinion;
  opinion.rows = 4;
  opinion.value = existing?.review.opinion ?? '';
  opinionLabel.append(opinion);
  const note = element('p', 'muted', `Your rating and review will be public on Mangrove, the open review site, under the name ${nickname}. `
    + 'Wayline shows your profile picture with your reviews.');
  const status = element('p', 'detail-review-form-status');
  status.setAttribute('role', 'status');
  const buttons = element('div', 'detail-review-form-buttons');
  const send = element('button', 'primary-button', existing ? 'Save changes' : 'Post review');
  send.type = 'submit';
  const cancel = element('button', 'text-button', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => done(false));
  buttons.append(send, cancel);
  form.append(stars, opinionLabel, note, buttons, status);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const chosen = Number(new FormData(form).get('stars'));
    if (!(chosen >= 1 && chosen <= 5)) return;
    const draft: ReviewDraft = { stars: chosen as ReviewDraft['stars'], opinion: opinion.value };
    form.inert = true;
    status.textContent = '';
    void (async () => {
      const key = existing?.key ?? await signingKey(account.id);
      const payload = existing ? reviewEdit(existing.review.signature, draft, nickname)
        : newReview(placeSubject(place.name, place.point), draft, nickname, osmFeature(place));
      const signature = await submitReview(await signPayload(key.key, payload));
      noteReviewChange(place, {
        removed: existing?.review.signature,
        added: {
          signature, rating: draft.stars * 20, nickname, issued: payload.iat, license: 'CC-BY-4.0', kid: key.publicKey,
          ...(payload.opinion ? { opinion: payload.opinion } : {}),
        },
      });
      done(true);
    })().catch((error: unknown) => {
      form.inert = false;
      status.textContent = message(error);
    });
  });
  return form;
}

/** Takes one of the account's own reviews down from Mangrove, once the person confirms. */
async function deleteOwnReview(place: Place, review: Review, key: AccountReviewKey) {
  if (!window.confirm(`Delete your review of ${place.name}? It comes off Mangrove too.`)) return false;
  await submitReview(await signPayload(key.key, reviewDeletion(review.signature)));
  noteReviewChange(place, { removed: review.signature });
  return true;
}

async function renderPlaceReviews(panel: HTMLElement, place: Place) {
  const url = reviewPlaceUrl(place);
  const account = reviewAccount;
  const [found, own] = await Promise.all([
    url ? placeReviews(place).catch(() => []) : Promise.resolve([]),
    account ? ownReviewers(account.id).catch(() => new Map<string, AccountReviewKey>()) : Promise.resolve(new Map<string, AccountReviewKey>()),
  ]);
  const reviews = withRecentChanges(place, found);
  // Reviewers who are accounts on this server show their picture, once they've been told it will.
  const kids = [...new Set(reviews.flatMap((review) => (review.kid ? [review.kid] : [])))].slice(0, 50);
  const pictures = kids.length
    ? await serverReviewerPictures(thisSite(), kids, { signal: AbortSignal.timeout(5000) })
      .then((answer) => new Map(answer.pictures.map((picture) => [picture.kid, picture.version])))
      .catch(() => new Map<string, number>())
    : new Map<string, number>();
  if (!panel.isConnected) return;
  const again = () => {
    panel.querySelector('.detail-reviews')?.remove();
    void renderPlaceReviews(panel, place);
  };
  const section = element('section', 'detail-reviews');
  const heading = element('div', 'detail-reviews-heading');
  heading.append(element('h3', '', 'Reviews'));
  const formSlot = element('div');
  if (url && account === undefined) heading.append(externalLink('Add a review on Mangrove', url));
  else if (url) {
    const write = element('button', 'text-button', 'Write a review');
    write.type = 'button';
    write.addEventListener('click', () => {
      // Read now, since the person may have signed in after the reviews were drawn.
      const writer = reviewAccount;
      if (!writer) {
        openAccount();
        return;
      }
      write.hidden = true;
      formSlot.replaceChildren(reviewForm(place, writer, (posted) => {
        if (posted) again();
        else {
          formSlot.replaceChildren();
          write.hidden = false;
          write.focus();
        }
      }));
      formSlot.querySelector<HTMLInputElement>('input')?.focus();
    });
    heading.append(write);
  }
  section.append(heading, formSlot);
  if (!reviews.length) {
    section.append(element('p', 'muted', 'No reviews available.'));
    panel.append(section);
    return;
  }
  const summary = reviewSummary(reviews);
  if (summary.count >= 1 && summary.average !== undefined) {
    const summaryBlock = element('div', 'detail-review-summary');
    const score = element('div', 'detail-review-score');
    const average = element('strong', 'detail-review-average', new Intl.NumberFormat(undefined, {
      minimumFractionDigits: 1, maximumFractionDigits: 1,
    }).format(summary.average));
    const stars = element('div', 'detail-review-stars');
    stars.setAttribute('aria-hidden', 'true');
    const filled = Math.round(summary.average);
    for (let value = 1; value <= 5; value++) {
      const star = icon('star');
      if (value <= filled) star.classList.add('is-filled');
      stars.append(star);
    }
    const totalLabel = `(${summary.count.toLocaleString()} ${summary.count === 1 ? 'review' : 'reviews'})`;
    score.append(average, stars, element('span', 'detail-review-count', totalLabel));
    const bars = element('ol', 'detail-review-bars');
    bars.setAttribute('aria-label', 'Rating breakdown');
    for (const bucket of summary.buckets) {
      const row = element('li', 'detail-review-bar-row');
      row.setAttribute(
        'aria-label',
        `${bucket.stars} ${bucket.stars === 1 ? 'star' : 'stars'}: ${bucket.count} ${bucket.count === 1 ? 'review' : 'reviews'}`,
      );
      const label = element('span', 'detail-review-bar-label', String(bucket.stars));
      label.setAttribute('aria-hidden', 'true');
      const track = element('span', 'detail-review-bar-track');
      track.setAttribute('aria-hidden', 'true');
      const fill = element('span', 'detail-review-bar-fill');
      fill.style.width = `${(bucket.share * 100).toFixed(1)}%`;
      track.append(fill);
      row.append(label, track);
      bars.append(row);
    }
    summaryBlock.append(score, bars);
    section.append(summaryBlock);
  }
  const list = element('ul', 'detail-review-list');
  let currentOrder: ReviewSort = 'newest';
  const renderItems = (order: ReviewSort) => {
    currentOrder = order;
    list.replaceChildren(...sortReviews(reviews, order).map((review) => {
      const item = element('li');
      const name = review.nickname || 'Mangrove reviewer';
      const author = element('strong');
      // Names link to the reviewer's page on Mangrove, which lists everything the same key signed.
      const version = review.kid ? pictures.get(review.kid) : undefined;
      if (review.kid && version !== undefined) {
        const picture = element('img', 'detail-review-picture');
        picture.src = reviewerPictureAddress(thisSite(), review.kid, version);
        picture.alt = '';
        picture.width = 24;
        picture.height = 24;
        picture.loading = 'lazy';
        author.append(picture);
      }
      author.append(review.kid ? externalLink(name, reviewerPage(review.kid)) : name);
      const byline = element('div', 'detail-review-byline');
      byline.append(author);
      if (review.rating !== undefined) {
        const rating = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(review.rating / 20);
        byline.append(element('span', '', rating + ' / 5'));
      }
      item.append(byline);
      if (review.opinion) item.append(element('p', 'detail-review-opinion', review.opinion));
      const credit = element('div', 'detail-review-credit');
      if (review.issued) {
        const date = new Date(review.issued * 1000);
        const stamp = element('time', '', date.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }));
        stamp.dateTime = date.toISOString();
        credit.append(stamp, ' · ');
      }
      const license = reviewLicenses[review.license];
      credit.append(externalLink('Original on Mangrove', originalReviewUrl(review.signature)), ' · ', externalLink(license.name, license.url));
      item.append(credit);
      const key = review.kid ? own.get(review.kid) : undefined;
      if (account && key) {
        const mine = element('div', 'detail-review-own');
        const edit = element('button', 'text-button', 'Edit');
        edit.type = 'button';
        edit.addEventListener('click', () => {
          item.replaceChildren(reviewForm(place, account, (posted) => (posted ? again() : renderItems(currentOrder)), { review, key }));
          item.querySelector<HTMLInputElement>('input:checked, input')?.focus();
        });
        const remove = element('button', 'text-button', 'Delete');
        remove.type = 'button';
        remove.addEventListener('click', () => {
          deleteOwnReview(place, review, key).then((deleted) => { if (deleted) again(); },
            (error: unknown) => window.alert(message(error)));
        });
        mine.append(edit, remove);
        item.append(mine);
      }
      return item;
    }));
  };
  if (reviews.length >= 2) {
    const sortLabel = element('label', 'detail-reviews-sort');
    const select = element('select');
    select.setAttribute('aria-label', 'Sort reviews');
    select.append(
      new Option('Newest', 'newest'),
      new Option('Highest rating', 'highest'),
      new Option('Lowest rating', 'lowest'),
    );
    select.addEventListener('change', () => renderItems(select.value as ReviewSort));
    sortLabel.append('Sort by', select);
    section.append(sortLabel);
  }
  renderItems('newest');
  section.append(list);
  panel.append(section);
}

function savePlaceButton(place: Place, notice: HTMLElement, compact = false) {
  return savedLists.saveButton(place, notice, compact);
}

function renderDetail(detail: HTMLElement, place: Place, photos: PlacePhoto[], overview: PlaceOverview | undefined) {
  const title = element('h2', '', place.name);
  title.id = detail.id + '-title';
  title.title = place.name;
  title.tabIndex = -1;
  detail.setAttribute('role', 'region');
  detail.setAttribute('aria-labelledby', title.id);
  const heading = element('div', 'detail-heading');
  const locality = isPopulatedPlace(place);
  detail.toggleAttribute('data-locality', locality);
  const kind = element('p', 'detail-kind');
  if (locality) kind.textContent = localitySubtitle(place);
  else kind.append(poiIcon(place), kindLabel(place));
  if (place.network) kind.append(' · ' + place.network);
  heading.append(title);
  const transit = place.stopIds?.length || (categories.transit.kinds as readonly string[]).includes(place.kind) ? stationDepartures(place, routeTime, beginSearchLoading) : undefined;
  if (transit) heading.append(transit.stopCodes);
  heading.append(kind);
  // Closed for now is said under the kind of place too, where it's seen before the details.
  if (isTemporarilyClosed(place)) heading.append(element('p', 'hours-closed detail-closed', 'Temporarily closed'));
  if (locality) renderLocalityWeather(heading, place, time);
  const overviewPanel = element('div');
  const reviewsPanel = element('div');
  const aboutPanel = element('div');
  detail.toggleAttribute('data-area-trail', Boolean(areaOrigin));
  const origin = areaOrigin && !samePlace(areaOrigin, place) ? areaOrigin : undefined;
  const tabs = placeDetailTabs(detail, { overview: overviewPanel, reviews: reviewsPanel, about: aboutPanel }, transit?.panel, origin);
  const navigation = element('div', 'detail-navigation');
  const close = iconAction('x', 'Close details', () => { closePlaceDetail(); }, 'icon-button detail-close');
  const scrollTitle = element('div', 'detail-scroll-title', place.name);
  scrollTitle.setAttribute('aria-hidden', 'true');
  navigation.append(scrollTitle, tabs.back, close);
  const header = element('header', 'detail-header');
  header.append(navigation, heading, tabs.tabList);
  const actions = element('div', 'detail-actions');
  const notice = element('p', 'muted detail-notice');
  notice.setAttribute('role', 'status');
  const save = savePlaceButton(place, notice);
  const directions = action('Directions', 'corner-up-right', () => directionsTo(place), 'emphasis');
  const nearby = action('Nearby', 'nearby', () => openNearbyChooser(place, nearby));
  const nearbyOpen = Boolean(nearbyChooser && samePlace(nearbyChooser.place, place));
  if (nearbyChooser && nearbyOpen) nearbyChooser.trigger = nearby;
  nearby.setAttribute('aria-controls', nearbySuggestions.id);
  nearby.setAttribute('aria-expanded', String(nearbyOpen));
  const copy = action('Share', 'share-2', () => { void share(place, copy); });
  actions.append(directions, save, nearby, copy);
  const osm = element('a', 'osm-link', 'View or edit in OpenStreetMap');
  const openMap = new URL('https://www.openstreetmap.org/');
  const feature = osmFeature(place);
  if (feature) openMap.pathname = '/' + feature;
  else openMap.hash = 'map=17/' + place.point[1] + '/' + place.point[0];
  osm.href = openMap.href;
  osm.target = '_blank';
  osm.rel = 'noopener noreferrer';
  osm.append(icon('external-link'));
  const contactInfo = element('ul', 'detail-info');
  if (!locality && place.address) addCopyDetailRow(contactInfo, 'map-pin', 'Address', place.address);
  if (place.openingHours) addHoursRow(contactInfo, place.openingHours, place);
  const website = websiteUrl(place.website);
  if (website) addWebsiteRow(contactInfo, website);
  if (place.phone) addPhoneRows(contactInfo, place.phone);
  const aboutInfo = element('ul', 'detail-info');
  if (place.aliases?.length) addDetailRow(aboutInfo, 'tag', 'Also known as ' + place.aliases.join(', '));
  if (!place.address) addCopyDetailRow(aboutInfo, 'map-pin', 'Coordinates', formatPoint(place.point));
  if (place.operator && place.operator !== place.network) addDetailRow(aboutInfo, 'info', 'Operated by ' + place.operator);
  const access = place.wheelchair;
  if (access === 'yes' || access === 'limited' || access === 'no') {
    const row = addDetailRow(aboutInfo, 'accessibility', wheelchairLabels[access]);
    if (access !== 'no') {
      row.tabIndex = -1;
      const badge = action('', 'accessibility', () => {
        tabs.select('about');
        row.focus();
      }, 'detail-accessibility');
      badge.dataset.tooltip = wheelchairLabels[access];
      badge.setAttribute('aria-label', wheelchairLabels[access]);
      badge.setAttribute('aria-controls', aboutPanel.id);
      kind.append(badge);
    }
  }
  const issues = element('a', 'osm-link', 'Report a map issue');
  const note = new URL('/note/new', openMap);
  note.hash = 'map=17/' + place.point[1] + '/' + place.point[0];
  issues.href = note.href;
  issues.target = '_blank';
  issues.rel = 'noopener noreferrer';
  const links = element('div', 'osm-links');
  links.append(osm, issues);
  const preview = element('div', 'detail-description detail-description-preview');
  const full = element('div', 'detail-description detail-description-full');
  full.id = detail.id + '-description';
  preview.hidden = full.hidden = true;
  overviewPanel.append(actions, preview);
  if (contactInfo.childElementCount) overviewPanel.append(contactInfo);
  if (!locality) renderGoodToKnow(overviewPanel, place, detail.id + '-good-to-know');
  renderPlaceMedia(overviewPanel, place, photos, (list, index, trigger) => gallery.open(place, list, trigger, index));
  aboutPanel.append(full);
  if (aboutInfo.childElementCount) aboutPanel.append(aboutInfo);
  aboutPanel.append(links);
  if (transit) {
    transit.panel.id = detail.id + '-departures';
    transit.button.setAttribute('aria-controls', transit.panel.id);
    transit.button.addEventListener('click', () => {
      tabs.openBoard(transit.button);
      void transit.showBoard();
    });
    overviewPanel.append(transit.summary);
  }
  renderPlaceDescription(preview, full, place, overview, () => {
    tabs.select('about');
    tabs.focusTab();
  });
  if (locality) {
    preview.prepend(element('h3', '', 'Quick facts'));
    renderLocalityRecommendations(overviewPanel, place,
      (item) => { void selectPlace(item); },
      (radius) => searchNearPlace(place, { category: 'hotels' }, radius));
  } else renderPlaceContribution(overviewPanel, place);
  renderPlaceCover(heading, place, photos);
  detail.replaceChildren(header, notice, overviewPanel, reviewsPanel, aboutPanel);
  if (transit) {
    detail.append(transit.panel);
    void transit.load().catch(() => {});
  }
  void renderPlaceReviews(reviewsPanel, place);
}
function clearAreaTrail() {
  if (!areaOrigin) return;
  areaOrigin = undefined;
  selectedArea = undefined;
  selected = undefined;
  cancelPlaceSelection();
  if (view !== 'route') byId(view === 'saved' ? 'saved-detail' : 'place-detail').hidden = true;
  mapView?.clearMark();
}

async function selectPlace(place: Place, fly = true, area?: MapArea, focusDetail = true) {
  // Recents only lists places; a place opened from it gets its page in the explore panel, as on Google Maps.
  if (view === 'recents') switchView('explore', !isPanelCollapsed());
  cancelInitialLocationCentering();
  stopPanelFrameMotion();
  if (draftingSearch) {
    updateBrowse();
    clearAreaTrail();
    if (view !== 'explore') switchView('explore');
  }
  closeNearbyChooser();
  dismissSearchExtras();
  if (place.id.startsWith('pin:') && place.name === 'Dropped pin') {
    showDroppedPin(place, fly);
    return;
  }
  cancelPlaceSelection();
  // Picking one of a list of results, from the list or its pin, leaves the map where it is and only moves the red
  // pin, as on Google Maps. The map pans just enough to show the pin if it is out of view, and never zooms.
  const pickedResult = fly && view === 'explore' && hasFullResults() && explorePins.some((item) => samePlace(item, place));
  // A city or area picked from its name on the map takes the selected style at once, as on Google Maps, while its
  // boundary and details load.
  if (isNameOnly(place) && !area && place.source === 'map') mapView?.selectTitle(place);
  const request = shareRequest;
  const selectedView = view;
  const active = document.activeElement;
  const finish = beginSearchLoading();
  finishPlaceLoading = finish;
  const stillSelected = () => request === shareRequest && view === selectedView;
  try {
    if (!area && !isNameOnly(place)) mapView?.mark(place.point, false, place);
    if (isNameOnly(place) && !area) {
      area = await areaForPlace(place).catch(() => undefined);
      // Outside Wayline's own area data, look the boundary up from OpenStreetMap by the label's place and kind.
      if (!area) area = await remoteArea(place);
      if (!stillSelected()) return;
      place = area?.properties.place ?? place;
    }
    const record = await placeDetails(place).catch(() => place);
    if (!stillSelected()) return;
    const [indexed, overview] = await Promise.all([
      placePhotos(record).catch(() => []),
      record.description?.trim() ? undefined : placeOverview(record).catch(() => undefined)
        // Places the overview file doesn't cover (or a site with no overview file) read theirs live, as photos do.
        .then((overview) => overview ?? liveOverview(record.wikidata).catch(() => undefined)),
    ]);
    if (!stillSelected()) return;
    // Places outside the photo index lead with their own Commons photos, as soon as they arrive.
    let photos = indexed;
    let latePhotos: Promise<PlacePhoto[]> | undefined;
    if (!photos.length) {
      const live = liveCoverPhotos(record);
      const quick = await Promise.race([live, new Promise<undefined>((resolve) => window.setTimeout(resolve, coverPhotoWaitMs))]);
      if (!stillSelected()) return;
      if (quick) photos = quick;
      else latePhotos = live;
    }
    dismissDroppedPin();
    if (view === 'explore' && hasFullResults() && (hasSeparatePlacePane() || !visiblePlaceDetail())) {
      resultsScrollBeforeDetail = resultsList.scrollTop;
    }
    selected = record;
    selectedArea = area;
    if (!areaOrigin && (isNameOnly(place) || place.areaM2 || record.areaM2)) areaOrigin = record;
    if (!active?.closest('.place-detail')) {
      detailReturnFocus = active instanceof HTMLElement && active.matches('button, input') ? active : undefined;
    }
    const restoreFocus = document.activeElement === active || document.activeElement === document.body;
    const detail = byId(view === 'saved' ? 'saved-detail' : 'place-detail');
    detail.removeAttribute('data-detail-scrolled');
    renderDetail(detail, record, photos, overview);
    recents.remember(record, photos);
    void latePhotos?.then((found) => {
      if (!found.length) return;
      recents.setPhoto(record, found);
      const heading = detail.querySelector<HTMLElement>(':scope > header .detail-heading');
      if (selected === record && heading && !heading.parentElement?.querySelector(':scope > .detail-photo')) {
        renderPlaceCover(heading, record, found);
      }
    });
    detail.hidden = false;
    detail.removeAttribute('data-sliding-out');
    detail.inert = false;
    if (!isPanelCollapsed()) setPanelOpen(true);
    else syncSearchPanelToggle();
    syncSearchExtras();
    syncBrowseSelection();
    panelContent.scrollTop = 0;
    detail.scrollTop = 0;
    if (focusDetail && !resultsPanel.hidden && restoreFocus) detail.querySelector('h2')?.focus({ preventScroll: true });
    if (area) mapView?.showArea(area, fly);
    else if (isNameOnly(place)) {
      mapView?.clearMark();
      if (fly && isPopulatedPlace(record)) mapView?.fitPoints([record.point], () => {});
    } else if (pickedResult) {
      mapView?.mark(record.point, false, record);
      mapView?.keepInView(record.point);
    } else mapView?.mark(record.point, fly, record.id.startsWith('pin:') ? undefined : record);
    // A selected city, town or neighbourhood keeps its name on the map, as in Google Maps.
    if (isNameOnly(place) || isNameOnly(record)) mapView?.selectTitle(record);
    mapLayers.moved();
  } finally {
    if (finishPlaceLoading === finish) finishPlaceLoading = undefined;
    finish();
  }
}

async function openSharedPlace(fly = true) {
  cancelPlaceSelection();
  const request = shareRequest;
  const previousView = view;
  const params = new URLSearchParams(location.hash.slice(1));
  const reference = params.get('place');
  const fallback = parseCoordinates(params.get('pin') ?? '');
  if (!reference && !fallback) return;
  cancelInitialLocationCentering();
  const finish = beginSearchLoading();
  finishPlaceLoading = finish;
  try {
    const match = reference ? await findPlaceByReference(reference).catch(() => undefined) ?? await areaByReference(reference) : undefined;
    const place = match && onMap(match.point) ? match : fallback;
    if (request !== shareRequest || previousView !== view || !place || !onMap(place.point)) return;
    if (view !== 'explore') switchView('explore');
    await selectPlace(place, fly, undefined, false);
  } finally {
    if (finishPlaceLoading === finish) finishPlaceLoading = undefined;
    finish();
  }
}
/**
 * The address bar follows what's on screen, as in Google Maps: the open panel, then the map position (see
 * address.ts). Opening another place, search, directions or list adds a history entry, so Back and Forward step
 * through them; moving the map or changing something inside the same panel only rewrites the current entry.
 */
let addressSettling = true;
let addressRestores = 0;
let addressTimer: number | undefined;
// While the page opens, or Back or Forward is putting a view back, changes rewrite the current entry instead of
// adding new ones. The person's next press or key ends that.
for (const type of ['pointerdown', 'keydown'] as const) {
  document.addEventListener(type, () => { addressSettling = false; }, { capture: true });
}

function currentPanel(): AddressPanel {
  if (view === 'route') {
    const link = directionsLink();
    return link ? { kind: 'directions', route: new URL(link).hash.slice(1) } : { kind: 'directions' };
  }
  // A collapsed side panel still has its place or list open, as in Google Maps, so the address keeps it.
  const panelShown = !resultsPanel.hidden || isPanelCollapsed();
  if (!droppedPin.hidden && droppedPoint) return { kind: 'place', pin: droppedPoint };
  const detail = view === 'explore' ? byId('place-detail') : view === 'saved' ? byId('saved-detail') : undefined;
  if (selected && panelShown && detail && !detail.hidden) {
    return { kind: 'place', pin: selected.point, reference: placeReference(selected) };
  }
  if (view === 'saved' || view === 'recents') return panelShown ? { kind: 'list', list: view } : { kind: 'none' };
  const query = hasFullResults() ? submittedSearch ?? browseText(activeBrowse) : '';
  return query ? { kind: 'search', query } : { kind: 'none' };
}

const safeDecode = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };
const editorInAddress = () => new URLSearchParams(location.hash.slice(1)).has('edit');

function syncAddress() {
  if (!mapView || addressRestores || editorInAddress()) return;
  // Wait for a place, search or directions that is still loading, so the address never shows the gap before it.
  if (finishPlaceLoading || searchLoads.size) {
    scheduleAddressSync();
    return;
  }
  const panel = currentPanel();
  const hash = addressHash(panel, mapView.browseViewport());
  // Compare unescaped, since a browser may show the same address with different escapes.
  if (safeDecode(location.hash) === safeDecode('#' + hash)) return;
  const url = location.pathname + location.search + '#' + hash;
  if (addressSettling || panelKey(parseAddress(location.hash).panel) === panelKey(panel)) history.replaceState(history.state, '', url);
  else history.pushState(null, '', url);
}

function scheduleAddressSync() {
  clearTimeout(addressTimer);
  addressTimer = window.setTimeout(syncAddress, 150);
}

/** Opens the panel an address describes. With no map position in it, a place is flown to, as a share link is. */
async function showAddressPanel(panel: AddressPanel, fly: boolean) {
  switch (panel.kind) {
    case 'place':
      await openSharedPlace(fly);
      return;
    case 'directions':
      if (panel.route) await openSharedRoute();
      else if (view !== 'route') void openDirections();
      return;
    case 'list':
      openView(panel.list);
      return;
    case 'search': {
      dismissDroppedPin();
      if (view !== 'explore') switchView('explore');
      const showing = hasFullResults() ? submittedSearch ?? browseText(activeBrowse) : '';
      if (showing && panelKey({ kind: 'search', query: showing }) === panelKey(panel)) {
        closePlaceDetail(false);
        return;
      }
      searchInput.value = panel.query;
      byId<HTMLFormElement>('search-form').requestSubmit();
      return;
    }
    default:
      dismissDroppedPin();
      if (view === 'explore' && !hasFullResults() && visiblePlaceDetail()) closePlaceDetail(false);
      else clearSearchAndClosePanel();
  }
}

/** Back and Forward, or an address typed into the bar: put that panel and map position back. */
async function restoreAddress() {
  if (editorInAddress()) {
    openEditorFromAddress();
    return;
  }
  const { panel, camera } = parseAddress(location.hash);
  addressSettling = true;
  addressRestores++;
  try {
    const showing = currentPanel();
    // Directions keep one key while open, so a different trip typed into the bar is compared in full.
    const otherTrip = panel.kind === 'directions' && panel.route && (showing.kind !== 'directions' || showing.route !== panel.route);
    if (otherTrip || panelKey(panel) !== panelKey(showing)) await showAddressPanel(panel, !camera);
    if (camera && onMap(camera.center)) mapView?.jumpTo?.(camera.center, camera.zoom);
  } finally {
    addressRestores--;
    scheduleAddressSync();
  }
}
/** Opens a shared directions link: fills in the directions panel and plans the route, as the sender had it. */
async function openSharedRoute() {
  const link = parseRouteLink(location.hash);
  if (!link) return false;
  cancelPlaceSelection();
  cancelInitialLocationCentering();
  const request = ++shareRequest;
  const finish = beginSearchLoading();
  finishPlaceLoading = finish;
  try {
    const places = await Promise.all(link.stops.map((stop) => stop.here ? undefined : sharedStop(stop)));
    if (request !== shareRequest) return true;
    routeForm.querySelector<HTMLInputElement>('input[name="mode"][value="' + link.mode + '"]')!.checked = true;
    for (const input of routeForm.querySelectorAll<HTMLInputElement>('input[name="drive-avoid"]')) {
      input.checked = link.avoid?.includes(input.value as DriveAvoidOption) ?? false;
    }
    resetRoute();
    routeStatus.textContent = '';
    switchView('route');
    // Leaving another view cancels pending place requests, so the route waits on its own count from here.
    const planRequest = shareRequest;
    setRouteStopCount(places.length - 1);
    updateRouteStops();
    const preference = routeForm.querySelector<HTMLInputElement>('input[name="route-preference"][value="' + (link.preference ?? 'recommended') + '"]:not(:disabled)');
    if (preference) preference.checked = true;
    routeTiming.value = link.timing?.kind ?? 'now';
    if (link.timing) routeDate.value = link.timing.at;
    syncRouteTiming();
    routeSides().forEach((side, index) => {
      const place = places[index];
      if (place) setEndpoint(side, place);
      else writeRouteField(side, { text: '', place: undefined });
    });
    const points = places.filter((place): place is Place => Boolean(place)).map((place) => place.point);
    // Frame the trip first: trip times are read in the time zone of the map's view.
    await new Promise<void>((settled) => mapView ? mapView.fitPoints(points, settled) : settled());
    if (planRequest !== shareRequest || view !== 'route') return true;
    // A trip that ends at "here" ends at the reader's own location, once the browser may tell it.
    if (link.stops.length > 1 && link.stops.at(-1)!.here) {
      const destination = routeSides().at(-1)!;
      const point = devicePoint ?? ((await locationPermission)?.state === 'granted' ? await deviceLocation() : undefined);
      if (planRequest !== shareRequest || view !== 'route') return true;
      if (point) setEndpoint(destination, pin(point, deviceLocationLabel));
      else if (!link.stops[0].here) {
        routeInputs[destination].focus();
        return true;
      }
    }
    if (link.stops[0].here) await openDirections();
    else planSelectedEndpoints();
    return true;
  } finally {
    if (finishPlaceLoading === finish) finishPlaceLoading = undefined;
    finish();
  }
}
async function sharedStop(stop: Exclude<LinkStop, { here: true }>) {
  const match = stop.reference
    ? await findPlaceByReference(stop.reference).catch(() => undefined) ?? await areaByReference(stop.reference).catch(() => undefined)
    : undefined;
  if (match && onMap(match.point)) return match;
  // "Your location" names the reader's own position, so a shared stop never takes that name.
  const name = stop.name && stop.name !== deviceLocationLabel ? stop.name : undefined;
  return pin(stop.point, name);
}
function setEndpoint(side: Endpoint, place: Place) {
  endpoints[side] = place;
  const dropped = place.kind === 'Coordinates' && place.name === 'Dropped pin';
  routeInputs[side].value = dropped ? formatPoint(place.point) : place.name;
  // A stop on an empty spot shows its coordinates, then the nearest address once the lookup finds one.
  if (dropped) {
    void nearbyAddress(place.point, AbortSignal.timeout(8000)).then((address) => {
      if (!address || endpoints[side] !== place) return;
      endpoints[side] = { ...place, name: address };
      routeInputs[side].value = address;
    }).catch(() => {});
  }
}
function directionsTo(place: Place) {
  void openDirections(place);
}
function clickMap(point: Point, place?: Place, fly = true, keyboard = false) {
  if (view === 'route') {
    if (routeSuggestionSide) chooseRoutePlace(routeSuggestionSide, place ?? pin(point));
    return;
  }
  if (!place) {
    if (draftingSearch) updateBrowse();
    showDroppedPin(pin(point), false);
    return;
  }
  if (view !== 'explore' && (view !== 'saved' || !savedLists.panelPlaces().some((item) => samePlace(item, place)))) {
    switchView('explore', !isPanelCollapsed());
  }
  selectPlace(place, fly, undefined, keyboard);
}
function biasPoint(): Point {
  return mapView?.center() ?? [region.center[0], region.center[1]];
}
/** Places anywhere with this name, nearest the map's view first, for what the region's own search can't reach. */
const placesWorldwide = (query: string, center: Point) => worldSearch(query, center, mapView?.browseViewport().zoom);
/**
 * Asks the region's transit geocoder and the worldwide one together. Either can fail without losing the other.
 * `local` settles with the region's answers alone, so they can show before the slower worldwide ones in `all`.
 */
function geocodeEverywhere(query: string, center: Point, signal: AbortSignal) {
  const local = geocode(query, center, signal).catch((): Place[] => []);
  const all = Promise.all([local, placesWorldwide(query, center)]).then(([found, world]) => [...found, ...world]);
  return { local, all };
}
const hasFullResults = () => Boolean(activeBrowse || submittedSearch);
/**
 * Where result distances are measured from: the place a search is near, or the person's own location.
 * With neither, results show no distance, as in Google Maps, rather than one from the middle of the map.
 */
const distanceOrigin = (): Point | undefined => browseLocation?.point ?? devicePoint;

function syncNearbySearchControl() {
  cancelNearbySearch.hidden = !nearbyChooser && (draftingSearch || view !== 'explore' || resultsPanel.hidden
    || (!activeBrowse && !browseLocation?.name) || (Boolean(visiblePlaceDetail()) && !hasSeparatePlacePane() && !hasFullResults()));
}

function syncResultsMode() {
  const showingResults = hasFullResults();
  byId('app').toggleAttribute('data-browsing-category', showingResults);
  byId('search-results-controls').hidden = !showingResults;
  byId('search-result-count').hidden = !submittedSearch;
  byId('browse-count').hidden = !activeBrowse;
  refreshSearch.checked = refreshOnMove;
  searchResultArea.hidden = !showingResults || refreshSearch.checked;
  syncNearbySearchControl();
  syncSearchExtras();
  syncSearchTag();
}

function syncSearchArea() {
  mapView?.setSearchArea(view === 'explore' ? nearbySearchArea?.geometry : undefined);
}

function setBrowseLocation(location?: typeof browseLocation) {
  browseLocation = location;
  nearbySearchArea = location && nearbyAreaAt(location.point, location.radius);
  syncSearchArea();
}

function updateBrowse(active?: BrowseQuery) {
  if (draftingSearch) {
    draftingSearch = false;
    byId('app').removeAttribute('data-search-draft');
    currentSearch?.abort();
    clearTimeout(searchTimer);
  }
  cancelPlaceSelection();
  activeBrowse = active;
  submittedSearch = undefined;
  setBrowseLocation();
  categoryViewport = undefined;
  categoryFrame = undefined;
  categoryOrigin = undefined;
  syncResultsMode();
  byId('browse-filter-bar').hidden = !active;
  browseType.replaceChildren(new Option('All types', ''), ...(active?.kind ? [new Option(kindLabel({ kind: active.kind }), active.kind)] : []));
  browseType.value = active?.kind ?? '';
  browseCuisine.replaceChildren(
    new Option('Any cuisine', ''),
    ...(active?.cuisine ? [new Option(browseCuisineLabel(active.cuisine), active.cuisine)] : []),
  );
  browseCuisine.value = active?.cuisine ?? '';
  if (browseCuisine.parentElement) browseCuisine.parentElement.hidden = !active?.cuisine;
  browsePrice.disabled = true;
  browsePrice.options[0].text = 'No price data';
  if (browsePrice.parentElement) browsePrice.parentElement.hidden = true;
  syncBrowseFilters();
}

function searchNearPlace(place: Place, search: BrowseQuery | string, radius?: number) {
  clearTimeout(searchTimer);
  clearAreaTrail();
  switchView('explore');
  byId('place-detail').hidden = true;
  const text = typeof search === 'string' ? search : undefined;
  searchBeforePlace = undefined;
  searchInput.value = text ?? browseText(search as BrowseQuery);
  updateBrowse(typeof search === 'string' ? undefined : { ...search, nearMe: false });
  setBrowseLocation({ point: place.point, name: place.name, radius });
  submittedSearch = text;
  syncResultsMode();
  syncSearchPanelToggle();
  (text ? searchInput : browseCategory).focus({ preventScroll: true });
  void runExplore(false, true);
}

async function renderNearbySuggestions() {
  if (!nearbyChooser) return;
  const { place } = nearbyChooser;
  const query = searchInput.value.trim();
  const parsed = query ? parseBrowseQuery(query, await loadBrowseTerms()) : undefined;
  if (nearbyChooser?.place !== place || searchInput.value.trim() !== query) return;
  const match = parsed?.category;
  const rows = Object.entries(categories).flatMap(([key, { title, icon: glyph }]) => {
    const category = key as Category;
    if (query && match !== category && !normalize(title).includes(normalize(query))) return [];
    return [resultRow(icon(glyph), title, 'Nearby', () =>
      searchNearPlace(place, parsed?.category === category ? parsed : { category }))];
  });
  if (!rows.length) rows.push(action('Search nearby for ' + query, 'search', () => searchNearPlace(place, parsed ?? query)));
  nearbySuggestionsList.replaceChildren(...rows);
}

function openNearbyChooser(place: Place, trigger: HTMLButtonElement) {
  if (nearbyChooser && samePlace(nearbyChooser.place, place)) {
    closeNearbyChooser(true);
    return;
  }
  closeNearbyChooser();
  currentSearch?.abort();
  clearTimeout(searchTimer);
  nearbyChooser = { place, trigger, previousQuery: searchInput.value };
  trigger.setAttribute('aria-expanded', 'true');
  searchInput.value = '';
  searchInput.placeholder = 'Search nearby ' + place.name;
  searchInput.setAttribute('aria-controls', nearbySuggestions.id);
  nearbySuggestions.hidden = false;
  syncNearbySearchControl();
  syncSearchExtras();
  renderNearbySuggestions();
  searchInput.focus({ preventScroll: true });
}

function closeNearbyChooser(restoreFocus = false) {
  if (!nearbyChooser) return false;
  const { trigger, previousQuery } = nearbyChooser;
  nearbyChooser = undefined;
  nearbySuggestions.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  searchInput.value = previousQuery;
  searchInput.removeAttribute('aria-controls');
  syncBrowseFilters();
  syncSearchPanelToggle();
  syncNearbySearchControl();
  syncSearchExtras();
  if (restoreFocus) (trigger.isConnected ? trigger : searchInput).focus({ preventScroll: true });
  return true;
}

function syncBrowseFilters() {
  const category = activeBrowse?.category;
  browseCategory.value = category ?? '';
  browseOpen.checked = Boolean(activeBrowse?.openNow);
  browseRating.value = String(activeBrowse?.minRating ?? '');
  browsePrice.value = String(activeBrowse?.priceLevel ?? '');
  browseCuisine.value = activeBrowse?.cuisine ?? '';
  if (browseCuisine.parentElement && activeBrowse?.cuisine) browseCuisine.parentElement.hidden = false;
  searchInput.placeholder = 'Search Wayline';
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-category]')) {
    button.setAttribute('aria-pressed', String(button.dataset.category === category));
  }
}

// The words a browse search shows in the search box, as if they had been typed.
function browseText(browse?: BrowseQuery) {
  if (!browse) return '';
  if (browse.cuisine) return browseCuisineLabel(browse.cuisine);
  if (browse.category) return categories[browse.category].title;
  return browse.kind ? kindLabel({ kind: browse.kind }) : '';
}

function browseCuisineLabel(cuisine: string) {
  return formatCuisineLabel(cuisine);
}

function cancelInitialLocationCentering() {
  initialLocationPending = false;
}

function centerOnInitialLocation() {
  if (!initialLocationPending || !mapReadyForLocation || !mapView || !devicePoint) return;
  cancelInitialLocationCentering();
  mapView.centerOn(devicePoint);
}

function updateDeviceLocation(coords?: GeolocationCoordinates) {
  const point: Point | undefined = coords && [coords.longitude, coords.latitude];
  devicePoint = point && onMap(point) ? point : undefined;
  saveLocation(devicePoint);
  mapView?.setLocation(devicePoint);
  centerOnInitialLocation();
}

async function watchSharedLocation() {
  const permission = await locationPermission;
  if (!permission || !navigator.geolocation) return;
  let watch: number | undefined;
  const sync = () => {
    if (permission.state === 'granted') {
      watch ??= navigator.geolocation.watchPosition(({ coords }) => updateDeviceLocation(coords), (error) => {
        if (error.code === error.PERMISSION_DENIED) updateDeviceLocation();
      }, { maximumAge: 60_000 });
    } else {
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      watch = undefined;
      updateDeviceLocation();
    }
  };
  permission.addEventListener('change', sync);
  sync();
}

function readDeviceLocation(timeout: number): Promise<GeolocationCoordinates> {
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
    ({ coords }) => resolve(coords), reject, { timeout, maximumAge: 60_000 },
  ));
}

async function deviceLocation(): Promise<Point | undefined> {
  if (!navigator.geolocation) return;
  try {
    updateDeviceLocation(await readDeviceLocation(5000));
    return devicePoint;
  } catch {
    return undefined;
  }
}

function isDeviceEndpoint(place?: Place) {
  return place?.kind === 'Coordinates' && place.name === deviceLocationLabel;
}

function closeRouteSuggestions() {
  window.clearTimeout(routeSuggestionTimer);
  currentRouteSuggestions?.abort();
  routeSuggestionSide = undefined;
  routeSuggestions.hidden = true;
  document.documentElement.classList.remove('picking');
}

function rememberRoutePlace(place: Place) {
  if (place.kind === 'Coordinates') return;
  recentRoutePlaces = [place, ...recentRoutePlaces.filter((item) => !samePlace(item, place))].slice(0, 8);
  storeLocal('route-recent', recentRoutePlaces);
}

function chooseRoutePlace(side: Endpoint, place: Place) {
  if (!onMap(place.point)) {
    routeStatus.textContent = 'Choose a point on the map.';
    return;
  }
  resetRoute();
  closeRouteSuggestions();
  setEndpoint(side, place);
  rememberRoutePlace(place);
  if (!isDeviceEndpoint(place)) mapView?.mark(place.point, false, place.kind === 'Coordinates' ? undefined : place);
  const next = routeSides().find((endpoint) => !routeInputs[endpoint].value.trim());
  routeStatus.textContent = '';
  if (next) routeInputs[next].focus();
  else if (!planSelectedEndpoints()) byId('route-submit').focus({ preventScroll: true });
}

function showRouteSuggestions(side: Endpoint) {
  closeRouteSuggestions();
  routeSuggestionSide = side;
  if (routeStops.length === 1) byId('route-endpoints').append(routeSuggestions);
  else routeRow(side).after(routeSuggestions);
  routeSuggestions.hidden = false;
  document.documentElement.classList.add('picking');
  const query = endpoints[side] ? '' : routeInputs[side].value.trim();
  routeLocation.hidden = routeSides().some((endpoint) => endpoint !== side && isDeviceEndpoint(endpoints[endpoint]));
  routeLocation.disabled = false;
  routeSuggestionStatus.textContent = '';
  const controller = new AbortController();
  currentRouteSuggestions = controller;
  const { signal } = controller;
  const sides = routeSides();
  const index = sides.indexOf(side);
  const other = endpoints[sides[index - 1]] ?? endpoints[sides[index + 1]];
  const center = other?.point ?? biasPoint();
  const recents = [...recentRoutePlaces, ...recentSearches.flatMap((entry) => 'place' in entry ? [entry.place] : [])];
  const matchingRecents = query ? recents.filter((place) => normalize([place.name, place.address].filter(Boolean).join(' ')).includes(normalize(query))) : recents;
  const showPlaces = (places: Place[]) => {
    if (signal.aborted) return;
    const matches: Place[] = [];
    for (const place of [...matchingRecents, ...places]) {
      if (place.kind !== 'Coordinates' && !onMap(place.point)) continue;
      if (!matches.some((item) => samePlace(item, place))) matches.push(place);
    }
    const suggestions = matches.slice(0, 8);
    renderSuggestions(routePlaces, suggestions, (place) => chooseRoutePlace(side, place), center);
    routeSuggestionStatus.textContent = query && !suggestions.length ? 'No matching places.' : '';
  };
  if (!query) {
    showPlaces(savedLists.allPlaces());
    return;
  }
  showPlaces([]);
  const coordinates = parseCoordinates(query);
  if (coordinates) {
    showPlaces([coordinates]);
    return;
  }
  routeSuggestionTimer = window.setTimeout(async () => {
    try {
      const remote = query.length >= 3 ? geocodeEverywhere(query, center, signal) : undefined;
      showPlaces(await searchPlaces(query, center, [], 8));
      for (const answers of remote ? [remote.local, remote.all] : []) {
        const matches = await answers;
        if (signal.aborted) return;
        if (matches.length) showPlaces(await searchPlaces(query, center, matches, 8));
      }
    } catch {
      if (!signal.aborted) routeSuggestionStatus.textContent = 'Place suggestions are unavailable.';
    }
  }, 140);
}

function renderBrowseRows(places: Place[], append = false) {
  const list = resultsList;
  const now = new Date();
  const rowOffset = append ? list.children.length : 0;
  const active = document.activeElement;
  const restoreId = active instanceof HTMLButtonElement && list.contains(active) ? active.dataset.placeId : undefined;
  let restoreFocus: HTMLButtonElement | undefined;
  const rows = places.map((place, index) => {
    const card = element('li', 'browse-card');
    const button = element('button', 'browse-place');
    button.type = 'button';
    button.dataset.placeId = place.id;
    if (place.id === restoreId) restoreFocus = button;
    const highlight = () => mapView?.highlightPlace?.(place);
    const clearHighlight = () => mapView?.highlightPlace?.();
    // Resting the pointer on a row also shows the place's card at its pin, as Google Maps does, without moving the map.
    card.addEventListener('pointerenter', (event) => {
      highlight();
      if (event.pointerType !== 'touch') hoverPreview?.row(place, card, () => mapView?.pinAnchor?.(place));
    });
    card.addEventListener('pointerleave', () => {
      clearHighlight();
      hoverPreview?.leave(card);
    });
    button.addEventListener('focus', highlight);
    button.addEventListener('blur', clearHighlight);
    button.addEventListener('click', () => { clearHighlight(); hoverPreview?.hide(); selectSearchResult(place); });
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
    button.append(summary);
    const actions = element('div', 'browse-actions');
    actions.append(action('Directions', 'corner-up-right', () => directionsTo(place)));
    card.append(button, actions);
    void placeDetails(place).catch(() => place).then((record) => {
      if (!card.isConnected) return;
      setMetadataParts(metadata, [...baseMetadata, wheelchairBadge(record.wheelchair), record.address]);
      const hours = record.openingHours?.trim();
      if (hours) {
        void browseHoursLabel(hours, record, rowOffset + index, now, clock24h).then((label) => {
          if (!label || !card.isConnected) return;
          if (availability.hasChildNodes()) availability.prepend(' · ');
          availability.prepend(label);
          availability.hidden = false;
        });
      }
      const phone = record.phone ? phoneNumbers(record.phone).next().value?.number : undefined;
      if (phone) availability.append(availability.hasChildNodes() ? ' · ' + phone : phone);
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
  syncBrowseSelection();
}

function syncBrowseSelection() {
  const open = !byId('place-detail').hidden;
  for (const button of byId('place-list').querySelectorAll<HTMLButtonElement>('.browse-place')) {
    if (open && button.dataset.placeId === selected?.id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function frameBrowseResults(places: Place[]) {
  const renderer = mapView;
  if (!renderer) return;
  const frame = Symbol();
  categoryFrame = frame;
  const points = nearbySearchArea?.bounds
    ?? places.slice(0, resultsPageSize).map(({ point }) => point).filter(onMap);
  renderer.fitPoints(points, () => {
    if (categoryFrame !== frame) return;
    categoryFrame = undefined;
    categoryViewport = renderer.browseViewport();
  });
}

function showResultsScrollbar() {
  if (!hasFullResults() || resultsList.scrollHeight <= resultsList.clientHeight) return;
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

function updateResultsScroll(nearEnd = false) {
  if (!hasFullResults() || !resultsList.clientHeight) return;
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
    if (view === 'explore') syncResultPins();
  }
  const scrollable = resultsList.scrollHeight > viewport;
  resultsList.tabIndex = scrollable ? 0 : -1;
  if (!scrollable) {
    resultsList.removeAttribute('data-scrollbar');
    resultsList.removeAttribute('data-scrollbar-track');
  }
  resultsBackToTop.hidden = !scrollable || resultsList.scrollTop < Math.max(240, viewport * 0.8);
}

function displayBrowseResults(places: Place[], complete = true, preservePages = false) {
  byId(submittedSearch ? 'search-result-count' : 'browse-count').textContent = `${places.length} ${places.length === 1 ? 'place' : 'places'}`;
  rankedResults = places;
  resultsComplete = complete;
  explorePins = places.slice(0, preservePages ? Math.max(resultsPageSize, explorePins.length) : resultsPageSize);
  if (!preservePages) resultsList.scrollTop = 0;
  renderBrowseRows(explorePins);
  updateResultsEnd();
  updateResultsScroll();
  if (view === 'explore') syncResultPins();
}
function displayPlaces(heading: string, result: Place[]) {
  const title = byId('place-heading');
  title.textContent = heading;
  title.hidden = !heading;
  explorePins = searchInput.value.trim() ? result : [];
  rankedResults = [];
  resultsComplete = false;
  resultsBackToTop.hidden = true;
  resultsList.removeAttribute('tabindex');
  renderRows(resultsList, result, selectSearchResult);
  if (view === 'explore') syncResultPins();
}

function renderSuggestions(list: HTMLElement, places: Place[], choose: (place: Place) => void, origin: Point) {
  const counts = new Map<string, number>();
  for (const place of places) {
    const key = normalize(place.name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const isDuplicate = (place: Place) => (counts.get(normalize(place.name)) ?? 0) > 1;
  renderRows(list, places, choose, (place) =>
    suggestionSubtitle(place, origin, { disambiguate: isDuplicate(place) }));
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
      needsArea ? areaAt(place.point).catch(() => undefined) : Promise.resolve(undefined),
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
      let small = label.querySelector('small');
      if (next) {
        if (!small) { small = element('small'); label.append(small); }
        small.textContent = next;
      }
    });
  });
}

function displayLiveMatches(result: Place[]) {
  renderSuggestions(liveSearchMatches, result, selectSearchResult, biasPoint());
  liveSearchCredit.hidden = !result.some((place) => place.source === 'world');
  syncSearchExtras();
}
async function loadSearchSuggestions(query: string) {
  const controller = new AbortController();
  currentSearch = controller;
  const coordinates = parseCoordinates(query);
  const bias = biasPoint();
  const server = coordinates ? undefined : await worldSuggestions(query, bias, liveMatchLimit, controller.signal);
  if (controller.signal.aborted) return;
  const result = coordinates ? (onMap(coordinates.point) ? [coordinates] : [])
    : server?.length ? server : await searchPlaces(query, bias, [], liveMatchLimit).catch(() => []);
  if (controller.signal.aborted || !draftingSearch) return;
  displayLiveMatches(result);
  // Then look beyond the region's own index, once typing pauses, unless a place nearby already has exactly that name.
  if (coordinates || query.length < 3 || directMatch(query, bias, result)) return;
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (controller.signal.aborted) return;
  const world = await placesWorldwide(query, bias);
  if (!world.length || controller.signal.aborted || !draftingSearch) return;
  const merged = await searchPlaces(query, bias, [...result, ...world], liveMatchLimit).catch(() => result);
  if (!controller.signal.aborted && draftingSearch) displayLiveMatches(merged);
}
/** How far beyond an empty view the nearest matches may be; past the area the data covers, the nearest known ones can be in another province. */
const nearestReachMetres = 50_000;
function refreshBrowseArea() {
  const collapsed = isPanelCollapsed();
  if (draftingSearch || view !== 'explore' || (resultsPanel.hidden && !collapsed) || !hasFullResults()
    || !categoryViewport || !mapView || categoryFrame) return;
  if (!refreshSearch.checked) return;
  if (!collapsed && !wideBrowsePane.matches && !byId('place-detail').hidden) return;
  const { bounds: [[west, south], [east, north]] } = mapView.browseViewport();
  const [[previousWest, previousSouth], [previousEast, previousNorth]] = categoryViewport.bounds;
  const moved = Math.max(Math.abs(west - previousWest), Math.abs(east - previousEast)) > (previousEast - previousWest) * 0.01
    || Math.max(Math.abs(south - previousSouth), Math.abs(north - previousNorth)) > (previousNorth - previousSouth) * 0.01;
  if (moved) {
    setBrowseLocation();
    if (activeBrowse?.near) activeBrowse = { ...activeBrowse, near: undefined };
    syncNearbySearchControl();
    void runExplore(false, false, true);
  }
}
async function runExplore(submit = false, frame = false, searchArea = false, parseInput = false) {
  cancelInitialLocationCentering();
  currentSearch?.abort();
  const controller = new AbortController();
  currentSearch = controller;
  const finish = beginSearchLoading(controller.signal);
  const query = parseInput ? searchInput.value.trim() : submittedSearch ?? (searchBeforePlace ?? searchInput.value).trim();
  exploreStatus.textContent = (submit || (searchArea && submittedSearch)) && query ? 'Searching…' : '';
  try {
    if (parseInput && submit && query && !parseCoordinates(query)) {
      const parsed = parseBrowseQuery(query, await loadBrowseTerms());
      if (controller.signal.aborted || view !== 'explore') return;
      if (!activeBrowse && parsed) updateBrowse(parsed);
      if (activeBrowse && parsed?.near) activeBrowse = { ...activeBrowse, near: parsed.near };
      if (!activeBrowse) {
        submittedSearch = query;
        syncResultsMode();
      }
      frame = hasFullResults();
      syncSearchPanelToggle();
    }
    const textSearch = submittedSearch;
    if (activeBrowse) {
      const browse = activeBrowse;
      const requestedViewport = mapView?.browseViewport();
      if (submit && browse.nearMe) {
        const location = await deviceLocation();
        if (controller.signal.aborted) return;
        setBrowseLocation(location ? { point: location } : undefined);
      }
      if (browse.near && !browseLocation && !searchArea) {
        const bias = biasPoint();
        const [local] = await searchPlaces(browse.near, bias, [], 1);
        if (controller.signal.aborted) return;
        const anchor = local ?? (submit
          ? (await searchPlaces(browse.near, bias, await geocodeEverywhere(browse.near, bias, controller.signal).all, 1))[0]
          : undefined);
        if (controller.signal.aborted) return;
        if (!anchor || !onMap(anchor.point)) {
          byId('place-heading').hidden = true;
          displayBrowseResults([]);
          exploreStatus.textContent = 'Could not find ' + browse.near + ' on the map.';
          return;
        }
        setBrowseLocation({ point: anchor.point, name: anchor.name });
        syncNearbySearchControl();
      }
      const center = browseLocation?.point ?? (frame ? biasPoint() : requestedViewport?.center ?? biasPoint());
      // With no location to search around, search what the map shows, never the whole place catalog ranked
      // from the map's centre: on a wide view that listed places in another city as "nearby". A new search
      // counts the whole map, including what sits behind the side panel, since its results are then framed
      // beside the panel; moving the map and searching again counts only the part left in view.
      const viewBounds = frame ? requestedViewport?.mapBounds : requestedViewport?.bounds;
      const bounds = !browseLocation ? viewBounds : undefined;
      const options = {
        spread: !browse.nearMe && !browseLocation?.name && (frame || Boolean(bounds)),
        kind: browseType.value || undefined,
        bounds,
        area: nearbySearchArea,
      };
      const candidates = await browseCandidates(browse, center, options);
      const ratings = browse.minRating ? await placeRatings() : undefined;
      if (controller.signal.aborted) return;
      const rating = ratings && ((place: Place) => ratings(place)?.score);
      const result = rankBrowsePlaces(browse, center, candidates, { ...options, rating }, candidates.length);
      // Nothing matches in view: list the nearest matches beyond it, as Google Maps does, without moving the map.
      const nearest = !result.length && bounds ? await nearestBeyond(bounds, async (area) => controller.signal.aborted ? [] : rankBrowsePlaces(browse, center,
        await browseCandidates(browse, center, { ...options, bounds: area, area: undefined }), { ...options, spread: false, bounds: area, rating }, Infinity),
      resultsPageSize, nearestReachMetres) : [];
      if (controller.signal.aborted) return;
      const shown = result.length ? result : nearest;
      const priceLevels = new Set((result.length ? candidates : nearest).flatMap(({ priceLevel }) => priceLevel ? [priceLevel] : []));
      browsePrice.disabled = !browse.priceLevel && !priceLevels.size;
      browsePrice.options[0].text = browsePrice.disabled ? 'No price data' : 'Any price';
      if (browsePrice.parentElement) browsePrice.parentElement.hidden = browsePrice.disabled;
      for (const option of Array.from(browsePrice.options).slice(1)) {
        option.disabled = !priceLevels.has(Number(option.value) as PriceLevel) && option.value !== browsePrice.value;
      }
      const category = browse.category ? categories[browse.category].title : browse.kind ? kindLabel({ kind: browse.kind }) : 'Places';
      const title = byId('place-heading');
      const near = browseLocation?.name ? 'near ' + browseLocation.name : browseLocation ? 'nearby' : nearest.length ? 'near this area' : 'in this area';
      const scope = browse.openNow ? (browseLocation?.name ? near + ' · Open now' : 'open now') : near;
      title.textContent = (browse.cuisine ? browseCuisineLabel(browse.cuisine) : category) + ' ' + scope;
      title.hidden = false;
      // Places beyond the view show how far they are from the middle of the map, unless there's a better place to measure from.
      const [[west, south], [east, north]] = bounds ?? [[0, 0], [0, 0]];
      categoryOrigin = distanceOrigin() ?? (nearest.length ? [(west + east) / 2, (south + north) / 2] : undefined);
      if (!browseType.value) {
        const types = new Map(shown.map((place) => [place.kind, kindLabel(place)]));
        browseType.replaceChildren(new Option('All types', ''), ...[...types].map(([kind, label]) => new Option(label, kind)));
      }
      if (!browse.cuisine) {
        const cuisines = extractCuisineOptions(shown);
        browseCuisine.replaceChildren(
          new Option('Any cuisine', ''),
          ...cuisines.map(({ value, label }) => new Option(label, value)),
        );
        browseCuisine.value = '';
        if (browseCuisine.parentElement) browseCuisine.parentElement.hidden = cuisines.length < 2;
      } else {
        if (![...browseCuisine.options].some((option) => option.value === browse.cuisine)) {
          browseCuisine.append(new Option(browseCuisineLabel(browse.cuisine), browse.cuisine));
        }
        browseCuisine.value = browse.cuisine;
        if (browseCuisine.parentElement) browseCuisine.parentElement.hidden = false;
      }
      displayBrowseResults(shown);
      if (submit && parseInput) recents.rememberSearch(query, browse.cuisine ? browseCuisineLabel(browse.cuisine) : category);
      categoryViewport = frame ? mapView?.browseViewport() : requestedViewport;
      if (frame && view === 'explore' && !resultsPanel.hidden && byId('place-detail').hidden && !finishPlaceLoading
        && (result.length || nearbySearchArea)) frameBrowseResults(result);
      const statusText = [browse.nearMe && (browseLocation ? 'Near your location' : 'Location unavailable, showing this area'),
        !result.length && (nearest.length ? 'None in this area. Showing the nearest ones outside it.'
          : bounds ? 'No matching places found.' : 'No matching places nearby.')].filter(Boolean).join(' · ');
      const hasActiveFilters = Boolean(browse.openNow || browse.minRating || browse.priceLevel || browse.kind || browse.cuisine);
      if (!shown.length && hasActiveFilters) {
        const clear = element('button', 'text-button explore-clear-filters', 'Clear filters');
        clear.type = 'button';
        clear.addEventListener('click', () => {
          activeBrowse = {
            category: activeBrowse?.category,
            nearMe: activeBrowse?.nearMe,
            near: activeBrowse?.near,
          };
          browseType.value = '';
          syncBrowseFilters();
          void runExplore();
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
        displayLiveMatches(onMap(coordinates.point) ? [coordinates] : []);
        return;
      }
      if (!onMap(coordinates.point)) {
        displayPlaces('Search results', []);
        exploreStatus.textContent = 'These coordinates are outside the map.';
        return;
      }
      displayPlaces('Search results', [coordinates]);
      exploreStatus.textContent = '';
      selectPlace(coordinates);
      return;
    }
    const viewport = mapView?.browseViewport();
    const center = browseLocation?.point ?? (searchArea ? viewport?.center ?? biasPoint() : biasPoint());
    const bounds = nearbySearchArea ?? (searchArea ? viewport?.bounds : undefined);
    const remote = submit || textSearch ? geocodeEverywhere(query, center, controller.signal) : undefined;
    const present = (result: Place[], complete: boolean, preservePages = false) => {
      if (textSearch) {
        const title = byId('place-heading');
        title.textContent = browseLocation?.name ? 'Search results near ' + browseLocation.name : 'Search results';
        title.hidden = false;
        categoryOrigin = distanceOrigin();
        displayBrowseResults(result, complete, preservePages);
      } else displayLiveMatches(result);
    };
    const limit = textSearch ? Infinity : liveMatchLimit;
    // Where the place index doesn't reach, search the named places on the map around the view instead.
    const onMapNearby = coverageAt(center, 'search') ? [] : mapView?.namedPlacesNearby?.() ?? [];
    const local = await searchPlaces(query, center, onMapNearby, limit, bounds);
    if (controller.signal.aborted) return;
    // Only a search that was just typed and sent opens a place by itself, never a search of an area or near a place.
    const opensDirectly = submit && textSearch && !searchArea && !browseLocation;
    const indexed = coverageAt(center, 'search');
    const direct = opensDirectly && indexed ? directMatch(query, center, local) : undefined;
    if (direct) {
      controller.abort();
      openDirectMatch(direct, query);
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
        openDirectMatch(regionalDirect, query);
        return;
      }
      present(partial, false, true);
    }
    const matches = await remote.all;
    if (controller.signal.aborted) return;
    const result = matches.length ? await searchPlaces(query, center, [...matches, ...onMapNearby], limit, bounds) : local;
    if (controller.signal.aborted) return;
    const remoteDirect = opensDirectly ? directMatch(query, center, result) : undefined;
    if (remoteDirect) {
      controller.abort();
      openDirectMatch(remoteDirect, query);
      return;
    }
    if (matches.length) present(result, true, true);
    else if (textSearch) {
      resultsComplete = true;
      updateResultsEnd();
      updateResultsScroll();
    }
    // A search that listed places is kept in Recents, so it can be run again from there.
    if (opensDirectly && result.length) recents.rememberSearch(query);
    if (textSearch) {
      categoryViewport = viewport;
      if (frame && view === 'explore' && !resultsPanel.hidden && byId('place-detail').hidden && !finishPlaceLoading
        && (result.length || nearbySearchArea)) frameBrowseResults(result);
    }
    exploreStatus.textContent = result.length ? '' : bounds ? 'No matching places in this area.' : 'No matching places or addresses.';
  } catch (error) {
    if (!controller.signal.aborted) exploreStatus.textContent = message(error);
  } finally {
    finish();
  }
}

const mode = () => new FormData(routeForm).get('mode') as Mode;
const routeSides = (): Endpoint[] => ['from', ...routeStops];
const routeRow = (side: Endpoint) => routeInputs[side].closest<HTMLDivElement>('.route-row')!;
const routeWaypointName = (side: Endpoint) => side === 'from' ? 'starting point' :
  side === routeStops.at(-1) ? 'destination' : 'stop ' + (routeStops.indexOf(side) + 1);

function updateRouteStops() {
  const multiple = routeStops.length > 1;
  const swap = byId('swap-route');
  setControlLabel(swap, multiple ? 'Reverse order of destinations' : 'Reverse starting point and destination');
  routeTransit.disabled = multiple;
  routeTransit.closest('label')!.title = multiple ? 'Transit supports one destination' : 'Transit';
  routeAddStop.disabled = mode() === 'TRANSIT' || routeStops.length >= maxDestinations;
  const hint = byId('route-stop-hint');
  hint.textContent = mode() === 'TRANSIT' ? 'Multiple stops are available for walking, biking, and driving.'
    : routeStops.length >= maxDestinations ? 'You can add up to nine destinations.' : '';
  hint.hidden = !hint.textContent;
  routeStops.forEach((side, index) => {
    const row = routeRow(side);
    const destination = index === routeStops.length - 1;
    const label = routeWaypointName(side);
    row.classList.toggle('route-intermediate', !destination);
    row.querySelector<HTMLElement>('.route-waypoint')!.dataset.number = String(index + 1);
    row.querySelector('label')!.textContent = destination && !multiple ? 'To' : label;
    routeInputs[side].placeholder = 'Choose ' + label + ', or click on the map…';
    row.querySelector('.route-search')!.setAttribute('aria-label', 'Search for ' + label);
    const reorder = row.querySelector<HTMLButtonElement>('.route-reorder')!;
    reorder.setAttribute('aria-label', 'Reorder ' + label);
    const remove = row.querySelector<HTMLButtonElement>('.route-remove')!;
    setControlLabel(remove, 'Remove this destination');
    remove.hidden = !multiple;
  });
  const currentMode = mode();
  byId('route-transit-options').hidden = currentMode !== 'TRANSIT';
  const avoidGroup = byId('route-drive-avoid');
  avoidGroup.hidden = currentMode !== 'CAR';
  for (const input of avoidGroup.querySelectorAll<HTMLInputElement>('input')) {
    input.disabled = avoidGroup.hidden;
  }
  const preferenceModes: [string, Mode[]][] = [
    ['transit', ['TRANSIT']], ['accessible', ['TRANSIT', 'WALK']], ['bike', cyclingElevation ? ['BIKE'] : []], ['drive', ['CAR']],
  ];
  for (const [preference, modes] of preferenceModes) {
    for (const label of routeForm.querySelectorAll<HTMLLabelElement>('[data-' + preference + '-preference]')) {
      label.hidden = !modes.includes(currentMode);
      label.querySelector('input')!.disabled = label.hidden;
    }
  }
  if (!routeForm.querySelector('[name="route-preference"]:checked:not(:disabled)')) {
    routeForm.querySelector<HTMLInputElement>('[name="route-preference"][value="recommended"]')!.checked = true;
  }
}

function routeFieldValue(side: Endpoint) {
  return { text: routeInputs[side].value, place: endpoints[side] };
}

function writeRouteField(side: Endpoint, { text, place }: ReturnType<typeof routeFieldValue>) {
  routeInputs[side].value = text;
  if (place) endpoints[side] = place;
  else delete endpoints[side];
}

function editRouteStops() {
  closeRouteSuggestions();
  resetRoute();
  routeStatus.textContent = '';
  updateRouteStops();
}

function moveRouteStop(from: number, to: number) {
  const sides = routeSides();
  if (from === to || to < 0 || to >= sides.length) return;
  const values = sides.map(routeFieldValue);
  const [moved] = values.splice(from, 1);
  values.splice(to, 0, moved);
  sides.forEach((side, index) => writeRouteField(side, values[index]));
  editRouteStops();
  routeRow(sides[to]).querySelector<HTMLButtonElement>('.route-reorder')!.focus({ preventScroll: true });
  byId('route-stop-status').textContent = (moved.text || 'Stop') + ' moved to position ' + (to + 1) + '.';
  planSelectedEndpoints();
}

function removeRouteStop(side: Destination) {
  if (routeStops.length === 1) return;
  const index = routeStops.indexOf(side);
  const values = routeStops.slice(index + 1).map(routeFieldValue);
  routeStops.slice(index).forEach((endpoint, offset) => {
    if (values[offset]) writeRouteField(endpoint, values[offset]);
  });
  const last = routeStops.pop()!;
  routeRow(last).remove();
  delete routeInputs[last];
  delete endpoints[last];
  editRouteStops();
  const remaining = routeStops[Math.min(index, routeStops.length - 1)];
  if (routeStops.length > 1) routeRow(remaining).querySelector<HTMLButtonElement>('.route-remove')!.focus();
  else routeAddStop.focus();
  byId('route-stop-status').textContent = 'Stop removed.';
  planSelectedEndpoints();
}

function bindRouteStop(side: Endpoint) {
  const row = routeRow(side);
  const handle = row.querySelector<HTMLButtonElement>('.route-reorder')!;
  if (side !== 'from') row.querySelector('.route-remove')!.addEventListener('click', () => removeRouteStop(side));
  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const index = routeSides().indexOf(side);
    moveRouteStop(index, index + (event.key === 'ArrowUp' ? -1 : 1));
  });
  const rowAt = (event: PointerEvent) => document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-route-stop]');
  let dropTarget: Element | null | undefined;
  const showTarget = (target?: Element | null) => {
    dropTarget?.classList.remove('route-drop-target');
    dropTarget = target === row ? undefined : target;
    dropTarget?.classList.add('route-drop-target');
  };
  handle.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    closeRouteSuggestions();
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', (event) => {
    if (handle.hasPointerCapture(event.pointerId)) showTarget(rowAt(event));
  });
  handle.addEventListener('pointerup', (event) => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const target = rowAt(event);
    const sides = routeSides();
    const index = sides.findIndex((endpoint) => routeRow(endpoint) === target);
    moveRouteStop(sides.indexOf(side), index);
  });
  handle.addEventListener('lostpointercapture', () => showTarget());
}

function addRouteStop() {
  if (routeAddStop.disabled) return;
  appendRouteStop();
  editRouteStops();
  routeInputs[routeStops.at(-1)!].focus();
}
function insertRouteStop(place: Place, insertAt: number) {
  if (mode() === 'TRANSIT' || routeStops.length >= maxDestinations) return;
  appendRouteStop();
  const sides = routeSides();
  const values = sides.map(routeFieldValue);
  values.pop();
  const index = Math.max(1, Math.min(values.length, insertAt));
  values.splice(index, 0, { text: '', place });
  sides.forEach((side, position) => {
    const entry = values[position];
    if (position === index && entry.place) setEndpoint(side, entry.place);
    else writeRouteField(side, entry);
  });
  rememberRoutePlace(place);
  editRouteStops();
  byId('route-stop-status').textContent = place.name + ' added as a stop.';
  planSelectedEndpoints();
}
function appendRouteStop() {
  const side: Destination = `stop-${routeStops.length}`;
  const row = routeRow('to').cloneNode(true) as HTMLElement;
  const input = row.querySelector('input')!;
  input.id = 'route-' + side;
  input.value = '';
  row.querySelector('label')!.htmlFor = input.id;
  routeDestinations.append(row);
  routeStops.push(side);
  routeInputs[side] = input;
  bindRouteInput(side);
  bindRouteStop(side);
}
/** Clears the directions form down to, or up to, this many destinations. */
function setRouteStopCount(count: number) {
  clearRouteStops();
  while (routeStops.length > Math.max(1, count)) {
    const last = routeStops.pop()!;
    routeRow(last).remove();
    delete routeInputs[last];
    delete endpoints[last];
  }
  while (routeStops.length < Math.min(count, maxDestinations)) appendRouteStop();
}

/**
 * Trip times use the clock where the trip starts: the region's own inside it, and the device's
 * elsewhere, because Wayline doesn't know every city's time zone.
 */
let tripZone = timeZoneAt([region.center[0], region.center[1]]) ?? deviceTimeZone();
function clockFormat(dated = false) {
  return zonedDateFormat('en-CA', {
    ...(dated ? { month: 'short', day: 'numeric' } : {}),
    hour: 'numeric', minute: '2-digit', hourCycle: clock24h ? 'h23' : 'h12',
  }, tripZone);
}
let clock = clockFormat();
let datedClock = clockFormat(true);
const time = (value: string) => clock.format(Date.parse(value));
const zonedDateFormatter = () => zonedDateFormat('sv-SE', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}, tripZone);
let zonedDate = zonedDateFormatter();
const regionDateTime = (utc: number) => zonedDate.format(utc).replace(' ', 'T');
function useTripClock(point: Point) {
  const zone = timeZoneAt(point) ?? deviceTimeZone();
  if (zone === tripZone) return;
  tripZone = zone;
  clock = clockFormat();
  datedClock = clockFormat(true);
  zonedDate = zonedDateFormatter();
}
function syncRouteTiming() {
  const scheduled = routeTiming.value !== 'now';
  byId('route-date-field').hidden = !scheduled;
  routeDate.disabled = !scheduled;
  routeDate.required = scheduled;
  if (scheduled && !routeDate.value) routeDate.value = regionDateTime(Date.now());
}
function routeInstant(value: string) {
  const desired = Date.parse(value + ':00Z');
  if (!Number.isFinite(desired)) throw new Error('Choose a date and time.');
  let instant = desired;
  for (let attempt = 0; attempt < 3; attempt++) {
    const local = regionDateTime(instant);
    if (local === value) return new Date(instant).toISOString();
    instant += desired - Date.parse(local + ':00Z');
  }
  throw new Error('Choose a valid date and time.');
}
function journeyTimeRange(startTime: string, endTime: string) {
  const start = Date.parse(startTime);
  const end = Date.parse(endTime);
  if (regionDateTime(start).slice(0, 10) !== regionDateTime(end).slice(0, 10)) {
    return datedClock.format(start) + ' – ' + datedClock.format(end);
  }
  return time(startTime) + ' – ' + time(endTime);
}
function routeTime(start: string, end?: string, className = '') {
  const node = element('time', className, end ? journeyTimeRange(start, end) : time(start));
  node.dateTime = start;
  node.dataset.routeTime = end ?? '';
  return node;
}
function drawJourneyOnMap() {
  mapView?.setRoute(activeJourney, routeAlternatives, (journey) => chooseJourney?.(journey));
}

const routeAlong = byId('route-along');
const routeAlongPanel = createRouteSearchPanel(routeAlong, {
  route() {
    const currentMode = mode();
    if (!activeJourney || currentMode === 'TRANSIT') return;
    const line = journeyRouteLine(activeJourney);
    const nav = activeJourney.navigation;
    return {
      points: line.points,
      legEndOffsets: line.legEndOffsets,
      ...(nav && line.points.length ? {
        detourContext: {
          mode: nav.mode as StreetMode,
          origin: line.points[0],
          destinations: nav.destinations,
          baseDuration: activeJourney.duration,
          baseDistance: routeDistance(activeJourney),
          options: nav.options,
        },
      } : {}),
    };
  },
  mapPlaces: () => mapView?.namedPlacesNearby?.() ?? [],
  mode: () => mode(),
  canAddStop: () => mode() !== 'TRANSIT' && routeStops.length < maxDestinations,
  addStop: (match) => insertRouteStop(match.place, match.legIndex + 1),
  onResults(places) {
    routeAlongPins = places;
    syncResultPins();
  },
});

function renderJourneys(journeys: Journey[], currentMode: Mode, scheduled: boolean) {
  const results = byId('route-results');
  const detail = byId('route-details');
  results.replaceChildren();
  if (!journeys.length) {
    routeStatus.textContent = currentMode === 'TRANSIT' ? 'No scheduled trips found. Try a different date, time, or service.' : 'No route found between these points.';
    return;
  }
  routeAlternatives = journeys;
  if (currentMode === 'BIKE') {
    cyclingElevation = journeys.some(hasRouteElevation);
    updateRouteStops();
  }
  const list = element('ul', 'journeys');
  list.setAttribute('aria-label', 'Route choices');
  const elevation = element('div', 'journey-elevation');
  const shareButton: HTMLButtonElement = action('Share directions', 'share-2', () => void shareDirections(shareButton), 'text-button route-share');
  results.append(shareButton, list, elevation);
  const credit = transitCredit(journeys);
  if (credit) results.append(credit);
  const cards = new Map<Journey, { card: HTMLElement; button: HTMLButtonElement; preview: HTMLElement }>();
  let resultsScroll = 0;

  returnToJourneys = () => {
    detail.hidden = true;
    detail.replaceChildren();
    routeForm.hidden = results.hidden = false;
    routeAlong.hidden = currentMode === 'TRANSIT' || !activeJourney;
    panelContent.scrollTop = resultsScroll;
    if (activeJourney) cards.get(activeJourney)?.button.focus({ preventScroll: true });
  };
  const showDetails = (journey: Journey) => {
    if (detail.hidden) resultsScroll = panelContent.scrollTop;
    closeRouteSuggestions();
    routeForm.hidden = results.hidden = routeAlong.hidden = true;
    detail.hidden = false;
    renderJourneyDetail(detail, journey, {
      currentMode, scheduled, routeTime,
      origin: routeInputs.from.value,
      destination: routeInputs[routeStops.at(-1)!].value,
      back: () => returnToJourneys?.(),
      download: () => saveJourney(journey, currentMode),
      share: (button) => void shareDirections(button),
      start: canNavigate(journey) ? () => beginNavigation(journey) : undefined,
    });
    panelContent.scrollTop = 0;
    detail.querySelector('button')?.focus({ preventScroll: true });
  };
  chooseJourney = (journey, details = !detail.hidden) => {
    if (!cards.has(journey)) return;
    closeRouteSuggestions();
    for (const [option, { card, button, preview }] of cards) {
      const isSelected = option === journey;
      card.toggleAttribute('data-selected', isSelected);
      button.setAttribute('aria-pressed', String(isSelected));
      preview.hidden = !isSelected;
    }
    activeJourney = journey;
    selected = undefined;
    if (currentMode === 'BIKE') renderCyclingElevation(elevation, journey);
    if (details) showDetails(journey);
    else {
      routeAlong.hidden = currentMode === 'TRANSIT';
      routeAlongPanel.refresh();
      if (results.getBoundingClientRect().top > panelContent.getBoundingClientRect().bottom - 105) {
        panelContent.scrollTop += results.getBoundingClientRect().top - panelContent.getBoundingClientRect().top - 84;
      }
    }
    drawJourneyOnMap();
  };
  // Fetch the navigation code once a route offers Start, so pressing it doesn't wait for the download.
  if (journeys.some(canNavigate)) void loadNavigation();
  journeys.forEach((journey, index) => {
    const { card, button, preview } = createJourneyCard(journey, {
      currentMode, scheduled, number: index + 1, routeTime,
      choose: (showDetails) => chooseJourney?.(journey, showDetails),
      start: canNavigate(journey) ? () => beginNavigation(journey) : undefined,
    });
    cards.set(journey, { card, button, preview });
    list.append(card);
  });
  chooseJourney(journeys[0], false);
}

let navigation: typeof import('./navigation') | undefined;
function loadNavigation() {
  return import('./navigation').then((module) => navigation = module);
}

async function beginNavigation(journey: Journey) {
  const { startNavigation } = navigation ?? await loadNavigation();
  startNavigation(journey, {
    map: () => mapView,
    time,
    ended: () => {
      if (view === 'route' && activeJourney) drawJourneyOnMap();
      syncResultPins();
    },
  });
}

function saveJourney(journey: Journey, currentMode: Mode) {
  const segments = journey.legs.map((leg) => decodeLine(leg.legGeometry))
    .filter((line) => line.length > 1)
    .map((line) => '<trkseg>' + line.map(([lon, lat]) => '<trkpt lat="' + lat + '" lon="' + lon + '"/>').join('') + '</trkseg>');
  if (!segments.length) return;
  const file = new Blob([
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Wayline" xmlns="http://www.topografix.com/GPX/1/1">',
    '<metadata><name>Wayline route</name><desc>Map data from OpenStreetMap contributors.'
      + (currentMode === 'TRANSIT' && region.transit?.credit ? ' ' + region.transit.credit.replace(/[<>&]/g, '') : '') + '</desc></metadata>',
    '<trk><name>Wayline route</name>' + segments.join('') + '</trk></gpx>',
  ], { type: 'application/gpx+xml' });
  const url = URL.createObjectURL(file);
  const link = element('a');
  link.download = 'wayline-' + currentMode.toLowerCase() + '.gpx';
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function resolveEndpoint(side: Endpoint, signal: AbortSignal) {
  const field = routeInputs[side].value.trim();
  const preset = endpoints[side] ?? parseCoordinates(field);
  if (preset) return preset;
  const center = biasPoint();
  const matches = await geocode(field, center, signal).catch(() => []);
  signal.throwIfAborted();
  const [match] = await searchPlaces(field, center, matches, 1);
  if (!match) throw new Error('Could not find the ' + routeWaypointName(side) + '. Try an address or a map point.');
  return match;
}
function resetRoute() {
  modeTimes.keep(tripKey());
  navigation?.stopNavigation();
  pendingRouteOrigin = undefined;
  currentRoute?.abort();
  currentRoute = undefined;
  if (activeJourney) mapView?.setRoute();
  activeJourney = undefined;
  routeAlternatives = [];
  chooseJourney = returnToJourneys = undefined;
  routeAlong.hidden = true;
  routeAlongPanel.clear();
  routeForm.hidden = byId('route-results').hidden = false;
  const detail = byId('route-details');
  detail.hidden = true;
  detail.replaceChildren();
  byId<HTMLButtonElement>('route-submit').disabled = false;
  byId('route-results').replaceChildren();
}
function planSelectedEndpoints() {
  if (view !== 'route' || !routeForm.checkValidity() || !routeSides().every((side) => endpoints[side])) return false;
  void runDirections();
  return true;
}
/** The options a mode plans with; other tabs use each mode's default preference. */
function routeOptionsFor(travelMode: Mode, preference: RouteOptions['preference'] = 'recommended'): RouteOptions {
  // Read checked boxes even while their group is hidden, so other tabs keep the saved choices.
  const checked = (name: string) => [...routeForm.querySelectorAll<HTMLInputElement>('input[name="' + name + '"]:checked')]
    .map((input) => input.value);
  const avoid = parseDriveAvoid(checked('drive-avoid'));
  return {
    transitServices: checked('transit-service'),
    preference,
    ...(travelMode === 'CAR' && avoid.length ? { avoid } : {}),
  };
}

/** Identifies the trip on the mode tabs: its stops, its time and the options every mode shares. */
function tripKey() {
  const points = routeSides().map((side) => endpoints[side]?.point);
  if (points.some((point) => !point)) return;
  const options = routeOptionsFor('CAR');
  return JSON.stringify([
    points.map((point) => point!.map((value) => value.toFixed(6))),
    routeTiming.value === 'depart' || routeTiming.value === 'arrive' ? [routeTiming.value, routeDate.value] : 'now',
    options.transitServices, options.avoid ?? [],
  ]);
}

function showModeTime(travelMode: TravelMode, time: ModeTime) {
  const label = routeForm.querySelector<HTMLElement>('[data-mode-time="' + travelMode + '"]');
  if (!label) return;
  label.dataset.state = time.state;
  label.removeAttribute('title');
  if (time.state === 'ready') {
    label.textContent = formatModeTime(time.seconds);
  } else if (time.state === 'none') {
    label.title = time.reason;
    const dash = element('span', '', '—');
    dash.setAttribute('aria-hidden', 'true');
    label.replaceChildren(dash, element('span', 'sr-only', time.reason));
  } else if (time.state === 'loading') {
    const dots = element('span', '', '…');
    dots.setAttribute('aria-hidden', 'true');
    label.replaceChildren(dots);
  } else {
    label.replaceChildren();
  }
}

/**
 * Plans one mode. Street modes go wherever this server's Valhalla tiles reach, and are held to the
 * region's routing coverage only when MOTIS has to plan them. Transit always asks the server first,
 * because its gateway can send plans on to Transitous beyond the region's own feeds.
 */
async function planTrip(places: Place[], travelMode: Mode, schedule: RouteTiming, options: RouteOptions,
  signal: AbortSignal) {
  const streetRouter = travelMode !== 'TRANSIT' && await valhallaServes(travelMode);
  signal.throwIfAborted();
  const outside = streetRouter ? undefined : coverageProblem(places.map((place) => place.point), travelMode);
  if (outside && travelMode !== 'TRANSIT') throw outside;
  const result = await planRoute(places, travelMode, schedule, signal, options).catch((error) => {
    if (outside && !signal.aborted) throw outside;
    throw error;
  });
  signal.throwIfAborted();
  if (outside && !result.length) throw outside;
  return result;
}

async function runDirections() {
  resetRoute();
  closeRouteSuggestions();
  const controller = new AbortController();
  currentRoute = controller;
  const currentMode = mode();
  const button = byId<HTMLButtonElement>('route-submit');
  button.disabled = true;
  routeStatus.textContent = 'Planning route…';
  const form = new FormData(routeForm);
  const preference = (form.get('route-preference') ?? 'recommended') as RouteOptions['preference'];
  const options = routeOptionsFor(currentMode, preference);
  let trip: { key: string; places: Place[]; schedule: RouteTiming } | undefined;
  try {
    useTripClock(biasPoint());
    const timing = routeTiming.value;
    const schedule = timing === 'depart' || timing === 'arrive'
      ? { kind: timing, time: routeInstant(routeDate.value) } as const : { kind: 'now' } as const;
    const sides = routeSides();
    const places = await Promise.all(sides.map((side) => resolveEndpoint(side, controller.signal)));
    if (controller.signal.aborted) return;
    useTripClock(places[0].point);
    places.forEach((place, index) => {
      setEndpoint(sides[index], place);
      rememberRoutePlace(place);
    });
    const key = tripKey()!;
    // Trips that leave now are only reused for a short while, because departures move on.
    modeTimes.keep(key, schedule.kind === 'now' ? 90_000 : Infinity);
    trip = { key, places, schedule };
    const reusable = preference === 'recommended';
    let result = reusable ? modeTimes.cached(key, currentMode) : undefined;
    if (!result) {
      modeTimes.pending(key, currentMode);
      try {
        result = await planTrip(places, currentMode, schedule, options, controller.signal);
        modeTimes.record(key, currentMode, { trips: result }, reusable);
      } catch (error) {
        modeTimes.record(key, currentMode, controller.signal.aborted ? undefined : { error });
        throw error;
      }
    }
    if (controller.signal.aborted) return;
    routeStatus.textContent = '';
    renderJourneys(result, currentMode, schedule.kind !== 'now');
  } catch (error) {
    if (!controller.signal.aborted) routeStatus.textContent = message(error);
  } finally {
    if (currentRoute === controller) {
      currentRoute = undefined;
      button.disabled = false;
    }
    // Only once the chosen mode has its answer, so the other tabs never hold it up.
    if (trip) fillModeTimes(trip.key, trip.places, trip.schedule);
  }
}

function fillModeTimes(key: string, places: Place[], schedule: RouteTiming) {
  // Transit plans one destination, so its tab stays empty for trips with stops.
  const modes = travelModes.filter((travelMode) => travelMode !== 'TRANSIT' || places.length === 2);
  void modeTimes.fill(key, modes, (travelMode, signal) =>
    planTrip(places, travelMode, schedule, routeOptionsFor(travelMode), signal)
      .then((trips) => {
        if (!trips.length) throw new Error(noTripReason(travelMode));
        return trips;
      }));
}

function closeMapMenu(afterClose?: () => void) {
  if (mapMenu.hasAttribute('data-closing')) return;
  const finish = () => {
    mapMenu.close();
    mapMenu.removeAttribute('data-closing');
    afterClose?.();
  };
  if (!afterClose) showSearchExtras();
  mapMenu.getBoundingClientRect();
  mapMenu.setAttribute('data-closing', '');
  const slide = mapMenu.getAnimations().find((animation) =>
    'transitionProperty' in animation && animation.transitionProperty === 'translate');
  if (slide) void slide.finished.then(finish, finish);
  else finish();
}

function openView(next: View) {
  if (mapMenu.open) {
    closeMapMenu(() => openView(next));
    return;
  }
  clearAreaTrail();
  if (next === 'route') {
    void openDirections();
    return;
  }
  switchView(next);
  if (next !== 'recents') byId(next === 'explore' ? 'place-detail' : 'saved-detail').hidden = true;
  syncSearchPanelToggle();
  (next === 'explore' ? searchInput : byId(next === 'recents' ? 'recents-title' : 'saved-heading')).focus();
}

async function openDirections(destination?: Place) {
  if (destination) {
    resetRoute();
    closeRouteSuggestions();
    showRouteOptions(false, false);
    routeStatus.textContent = '';
    if (routeStops.length > 1) setRouteStopCount(1);
    delete endpoints.from;
    routeInputs.from.value = '';
    setEndpoint(routeStops.at(-1)!, destination);
  }
  switchView('route');
  if (!byId('route-details').hidden) {
    byId('route-details').querySelector('button')?.focus();
    return;
  }

  const origin = routeInputs.from;
  if (isDeviceEndpoint(endpoints.from)) {
    delete endpoints.from;
    origin.value = '';
  }
  if (!destination && origin.value.trim()) {
    origin.focus();
    return;
  }

  const request = Symbol();
  pendingRouteOrigin = request;
  let point = devicePoint;
  if (!point) {
    origin.focus();
    if ((await locationPermission)?.state === 'granted' && pendingRouteOrigin === request) {
      point = devicePoint ?? await deviceLocation();
    }
  }
  if (pendingRouteOrigin !== request) return;
  pendingRouteOrigin = undefined;
  if (!point) return;

  setEndpoint('from', pin(point, deviceLocationLabel));
  if (planSelectedEndpoints()) return;
  const next = routeSides().find((side) => !routeInputs[side].value.trim());
  if (next) routeInputs[next].focus();
}
byId('tab-route').addEventListener('click', () => openView('route'));
function closeDirections() {
  switchView('explore');
  const control = byId('tab-route');
  (control.getClientRects().length ? control : searchInput).focus({ preventScroll: true });
}
byId('close-route').addEventListener('click', closeDirections);
function closeSearchPanel(keepDraft = false) {
  searchClosePending = false;
  clearAreaTrail();
  if (view === 'explore') {
    currentSearch?.abort();
    clearTimeout(searchTimer);
    updateBrowse();
    searchBeforePlace = undefined;
    if (!keepDraft) searchInput.value = '';
    byId('place-detail').hidden = true;
    exploreStatus.textContent = '';
    displayPlaces('', []);
  }
  setPanelOpen(false);
}
function closePlaceDetail(animate = true, focusSearch = false) {
  const detail = visiblePlaceDetail();
  if (!detail) return false;
  const returnToIdleSearch = view === 'explore' && !hasFullResults() && byId('place-heading').hidden && !exploreStatus.textContent;
  if (animate && returnToIdleSearch) {
    if (!panelEdgeMotion) {
      prepareSearchFieldForClose(focusSearch);
      slidePanelFrame(false, false, () => {
        closePlaceDetail(false, focusSearch);
        stopPanelFrameMotion();
      });
    }
    return true;
  }
  const slideOut = hasSeparatePlacePane() && matchMedia('(prefers-reduced-motion: no-preference)').matches;
  detail.toggleAttribute('data-sliding-out', slideOut);
  detail.hidden = true;
  detail.inert = slideOut;
  cancelPlaceSelection();
  if (areaOrigin) clearAreaTrail();
  else {
    selected = undefined;
    mapView?.clearMark();
  }
  syncSearchPanelToggle();
  syncSearchExtras();
  if (view === 'explore' && hasFullResults()) {
    syncBrowseSelection();
    if (slideOut) {
      void Promise.allSettled(detail.getAnimations().map((animation) => animation.finished)).then(() => {
        if (detail.hidden) detail.removeAttribute('data-sliding-out');
        detail.inert = false;
      });
    } else if (!wideBrowsePane.matches) byId('place-list').scrollTop = resultsScrollBeforeDetail;
  }
  if (returnToIdleSearch) closeSearchPanel();
  const focus = !focusSearch && detailReturnFocus?.isConnected && detailReturnFocus.getClientRects().length ? detailReturnFocus : searchInput;
  detailReturnFocus = undefined;
  if (!returnToIdleSearch || !searchDock.contains(document.activeElement)) focus.focus({ preventScroll: true });
  return true;
}
function prepareSearchFieldForClose(focusSearch = true) {
  closeNearbyChooser();
  cancelPlaceSelection();
  currentSearch?.abort();
  clearTimeout(searchTimer);
  searchClosePending = true;
  searchBeforePlace = undefined;
  searchInput.value = '';
  searchInput.placeholder = 'Search Wayline';
  if (focusSearch) searchInput.focus({ preventScroll: true });
  showSearchExtras();
}
function clearSearchAndClosePanel(keepDraft = false) {
  closeNearbyChooser();
  cancelPlaceSelection();
  selected = undefined;
  detailReturnFocus = undefined;
  if (view !== 'explore') switchView('explore');
  closeSearchPanel(keepDraft);
  mapView?.clearMark();
}
function slidePanelFrame(expand: boolean, moveDock: boolean, onFinish: (expanded: boolean) => void) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    onFinish(expand);
    return;
  }
  const app = byId('app');
  app.dataset.panelEdgeMotion = moveDock ? 'dock' : 'frame';
  if (expand) setPanelOpen(true);
  const detail = visiblePlaceDetail();
  for (const animation of [...resultsPanel.getAnimations(), ...(detail?.getAnimations() ?? [])]) {
    if (animation instanceof CSSAnimation && ['expand-details-panel', 'fade-in-details'].includes(animation.animationName)) {
      animation.finish();
    }
  }
  const distance = resultsPanel.getBoundingClientRect().right || panelEdgeToggle.getBoundingClientRect().left;
  const duration = 180;
  const motion = app.animate(
    [{ '--panel-edge-offset': `${-distance}px` }, { '--panel-edge-offset': '0px' }],
    { duration, easing: 'ease-in-out', fill: 'both' },
  );
  panelEdgeMotion = motion;
  resultsPanel.inert = true;
  if (!expand) {
    motion.currentTime = duration;
    motion.reverse();
  }
  motion.onfinish = () => {
    if (panelEdgeMotion !== motion) return;
    // Resolve the final offset before restoring the dock's ordinary CSS transitions.
    resultsPanel.getBoundingClientRect();
    onFinish(motion.playbackRate > 0);
  };
}
function closeSearchWithSlide() {
  if (panelEdgeMotion) return;
  prepareSearchFieldForClose();
  if (resultsPanel.getClientRects().length) slidePanelFrame(false, false, () => clearSearchAndClosePanel());
  else clearSearchAndClosePanel();
}
cancelNearbySearch.addEventListener('click', closeSearchWithSlide);
byId('panel-toggle').addEventListener('click', () => {
  if (panelEdgeMotion) return;
  if (draftingSearch && searchInput.value.length > 0) {
    currentSearch?.abort();
    clearTimeout(searchTimer);
    searchInput.value = '';
    liveSearchMatches.replaceChildren();
    syncSearchPanelToggle();
    showSearchExtras();
    searchInput.focus({ preventScroll: true });
    return;
  }
  if (!hasSeparatePlacePane() && !hasResultsBehindDetail() && closePlaceDetail(true, true)) return;
  if (resultsPanel.hidden && !searchInput.value) setPanelOpen(true);
  else closeSearchWithSlide();
});
panelEdgeToggle.addEventListener('click', () => {
  if (panelEdgeMotion) {
    if (byId('app').dataset.panelEdgeMotion === 'dock') panelEdgeMotion.reverse();
    return;
  }
  slidePanelFrame(resultsPanel.hidden, true, (expanded) => setPanelOpen(expanded, !expanded));
});
byId('dropped-pin-close').addEventListener('click', () => dismissDroppedPin(true));
const menuTitle = byId('map-menu-title');
const logoMotion = matchMedia('(prefers-reduced-motion: no-preference)');
let logoHoverTimer: number | undefined;
menuTitle.addEventListener('pointerenter', (event) => {
  if (event.pointerType === 'touch' || !logoMotion.matches || menuTitle.hasAttribute('data-unfolding')) return;
  logoHoverTimer = window.setTimeout(() => {
    if (mapMenu.open && menuTitle.matches(':hover') && logoMotion.matches) menuTitle.setAttribute('data-unfolding', '');
  }, 180);
});
menuTitle.addEventListener('pointerleave', () => window.clearTimeout(logoHoverTimer));
for (const event of ['animationend', 'animationcancel'] as const) {
  menuTitle.addEventListener(event, (event) => {
    if (event.animationName === 'unfold-wayline-mark') menuTitle.removeAttribute('data-unfolding');
  });
}
for (const button of menuButtons) {
  button.addEventListener('click', () => {
    if (photoViewer.contains(button)) photoViewer.close();
    closeNearbyChooser();
    mapMenu.showModal();
    button.setAttribute('aria-expanded', 'true');
  });
}
mapMenu.addEventListener('submit', (event) => {
  event.preventDefault();
  closeMapMenu();
});
mapMenu.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeMapMenu();
});
function outsideMapMenu(event: MouseEvent) {
  const { left, right, top, bottom } = mapMenu.getBoundingClientRect();
  return event.target === mapMenu
    && (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom);
}
let menuPointerStartedOutside = false;
mapMenu.addEventListener('pointerdown', (event) => {
  menuPointerStartedOutside = outsideMapMenu(event);
});
mapMenu.addEventListener('click', (event) => {
  if (menuPointerStartedOutside && outsideMapMenu(event)) closeMapMenu();
  menuPointerStartedOutside = false;
});
mapMenu.addEventListener('close', () => {
  window.clearTimeout(logoHoverTimer);
  for (const button of menuButtons) button.setAttribute('aria-expanded', String(mapMenu.open));
});
const accountDialog = byId<HTMLDialogElement>('account');
const shortcutsDialog = byId<HTMLDialogElement>('shortcuts-dialog');
const accountButton = byId<HTMLButtonElement>('account-button');
const openAccount = setupAccount(accountDialog, accountButton);
onAccountChange((account) => {
  if (account?.id !== reviewAccount?.id) forgetReviewKeys();
  reviewAccount = account;
});
accountButton.addEventListener('click', () => openAccount());
for (const dialog of [mapMenu, about, photoViewer, settings, accountDialog, shortcutsDialog]) dialog.addEventListener('close', focusRecentSearchInput);
shortcutsDialog.addEventListener('click', (event) => {
  if (event.target === shortcutsDialog) shortcutsDialog.close();
});
byId('shortcuts-list').replaceChildren(...shortcutGroups.map((group) => {
  const section = element('section', 'shortcuts-group');
  const list = element('dl');
  for (const item of group.items) {
    const row = element('div', 'shortcuts-row');
    const keys = element('dt');
    item.keys.forEach((key, index) => {
      if (index > 0) keys.append(element('span', 'shortcuts-plus', '+'));
      keys.append(element('kbd', '', key));
    });
    row.append(keys, element('dd', '', item.label));
    list.append(row);
  }
  section.append(element('h3', '', group.title), list);
  return section;
}));
byId('share-map').addEventListener('click', () => closeMapMenu(() => shareView()));
byId('open-settings').addEventListener('click', () => closeMapMenu(() => settings.showModal()));
byId('open-shortcuts').addEventListener('click', () => closeMapMenu(() => shortcutsDialog.showModal()));
sidebarSwitch.checked = readLocal<boolean>('show-sidebar', true) !== false;
function syncSidebar(animate = false) {
  if (animate) sidebar.setAttribute('data-sidebar-motion', '');
  sidebar.hidden = !sidebarFits.matches || !sidebarSwitch.checked;
  gallery.showRail(!sidebar.hidden);
  sidebarSwitch.closest<HTMLElement>('.sidebar-setting')!.hidden = !sidebarFits.matches;
}
syncSidebar();
sidebarFits.addEventListener('change', () => syncSidebar(true));
sidebarSwitch.addEventListener('change', () => {
  syncSidebar(true);
  storeLocal('show-sidebar', sidebarSwitch.checked);
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-view-link]')) {
  button.addEventListener('click', () => {
    if (photoViewer.contains(button)) photoViewer.close();
    openView(button.dataset.viewLink as View);
  });
}
function openAbout() {
  if (mapMenu.open) {
    closeMapMenu(openAbout);
    return;
  }
  about.showModal();
  const provenance = byId('map-provenance');
  if (!provenance.hidden) return;
  if (onlineBasemap) {
    provenance.textContent = `Basemap: ${onlineBasemap.name}. Place pages and suggested edits work anywhere on the map. `
      + `The full place index, address search and local transit cover ${region.area}.`;
    provenance.hidden = false;
    return;
  }
  void fetch(asset('provenance.json')).then(async (response) => {
    if (!response.ok) return;
    const { coverage, snapshot } = await response.json();
    const date = new Date(snapshot);
    const when = snapshot && Number.isFinite(+date) ? ' · OpenStreetMap snapshot ' + new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeZone: 'UTC' }).format(date) : '';
    provenance.textContent = coverage + when;
    provenance.hidden = false;
  }).catch(() => {});
}
for (const button of document.querySelectorAll('[data-about]')) {
  button.addEventListener('click', () => {
    if (photoViewer.contains(button)) photoViewer.close();
    openAbout();
  });
}
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-category]')) {
  button.addEventListener('click', () => {
    const category = button.dataset.category as Category;
    if (activeBrowse?.category === category) {
      // Pressing the chip again clears the search, like the clear button.
      clearTimeout(searchTimer);
      clearAreaTrail();
      switchView('explore');
      updateBrowse();
      byId('place-detail').hidden = true;
      searchBeforePlace = undefined;
      searchInput.value = '';
      syncSearchPanelToggle();
      void runExplore();
      return;
    }
    // A chip types its word into the search box and searches, exactly as if the person had typed it.
    closeNearbyChooser();
    searchInput.value = categories[category].title;
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    byId<HTMLFormElement>('search-form').requestSubmit();
  });
}
browseType.addEventListener('change', () => {
  activeBrowse = { ...activeBrowse, kind: browseType.value || undefined };
  void runExplore();
});
searchResultArea.addEventListener('click', () => {
  setBrowseLocation();
  if (activeBrowse?.near) activeBrowse = { ...activeBrowse, near: undefined };
  syncNearbySearchControl();
  void runExplore(false, false, true);
});
refreshSearch.addEventListener('change', () => {
  refreshOnMove = refreshSearch.checked;
  storeLocal('refresh-search-on-move', refreshOnMove);
  syncResultsMode();
  refreshBrowseArea();
});
browseCategory.addEventListener('change', () => {
  const category = (browseCategory.value || undefined) as Category | undefined;
  activeBrowse = { ...activeBrowse, category, kind: undefined, cuisine: category === 'food' ? activeBrowse?.cuisine : undefined };
  browseType.value = '';
  browseCuisine.value = activeBrowse.cuisine ?? '';
  searchInput.value = browseText(activeBrowse);
  syncBrowseFilters();
  void runExplore();
});
browseOpen.addEventListener('change', () => {
  activeBrowse = { ...activeBrowse, openNow: browseOpen.checked };
  void runExplore();
});
browseRating.addEventListener('change', () => {
  activeBrowse = { ...activeBrowse, minRating: Number(browseRating.value) || undefined };
  void runExplore();
});
browsePrice.addEventListener('change', () => {
  activeBrowse = { ...activeBrowse, priceLevel: (Number(browsePrice.value) || undefined) as PriceLevel | undefined };
  void runExplore();
});
browseCuisine.addEventListener('change', () => {
  activeBrowse = { ...activeBrowse, cuisine: browseCuisine.value || undefined };
  syncBrowseFilters();
  void runExplore();
});
photoViewer.addEventListener('close', () => {
  if (photoViewer.open || clipboardToast.parentElement !== photoViewer) return;
  dismissCopyConfirmation();
  byId('app').append(clipboardToast, clipboardStatus);
});
searchInput.addEventListener('focus', showSearchExtras);
searchInput.addEventListener('click', showSearchExtras);
searchInput.addEventListener('input', () => {
  if (nearbyChooser) {
    renderNearbySuggestions();
    return;
  }
  if (searchClosePending) clearSearchAndClosePanel(true);
  else stopPanelFrameMotion();
  currentSearch?.abort();
  cancelPlaceSelection();
  draftingSearch = true;
  byId('app').setAttribute('data-search-draft', '');
  syncSearchPanelToggle();
  showSearchExtras();
  clearTimeout(searchTimer);
  const query = searchInput.value.trim();
  if (query) searchTimer = setTimeout(() => { void loadSearchSuggestions(query); }, 90);
});
searchInput.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowDown') return;
  if (!searchDropdown.hidden) {
    event.preventDefault();
    if (!liveSearch.hidden) liveSearchMatches.querySelector('button')?.focus();
    else recentSearchPanel.querySelector('button')?.focus();
    return;
  }
  if (nearbyChooser) {
    event.preventDefault();
    nearbySuggestions.querySelector('button')?.focus();
    return;
  }
  if (view !== 'explore') return;
  const first = byId('place-list').querySelector('button');
  if (!first) return;
  event.preventDefault();
  clearAreaTrail();
  byId('place-detail').hidden = true;
  setPanelOpen(true);
  first.focus();
});
for (const suggestions of [nearbySuggestions, recentSearchPanel, liveSearch]) {
  suggestions.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const options = [...suggestions.querySelectorAll('button')];
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    event.preventDefault();
    if (event.key === 'ArrowUp' && index === 0) searchInput.focus();
    else options[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
  });
}
document.addEventListener('pointerdown', (event) => {
  if (!(event.target instanceof Node) || searchDock.contains(event.target)) return;
  dismissSearchExtras();
  if (nearbyChooser && !nearbyChooser.trigger.contains(event.target)) closeNearbyChooser();
});
byId('map').addEventListener('wheel', dismissSearchExtras, { capture: true, passive: true });
searchDock.addEventListener('focusout', (event) => {
  if (!(event.relatedTarget instanceof Node) || searchDock.contains(event.relatedTarget)) return;
  dismissSearchExtras();
  if (nearbyChooser && !nearbyChooser.trigger.contains(event.relatedTarget)) closeNearbyChooser();
});
byId('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (nearbyChooser) {
    const query = searchInput.value.trim();
    const chooser = nearbyChooser;
    if (query) void loadBrowseTerms().then((terms) => {
      if (nearbyChooser === chooser && searchInput.value.trim() === query) {
        searchNearPlace(chooser.place, parseBrowseQuery(query, terms) ?? query);
      }
    });
    else nearbySuggestions.querySelector('button')?.focus();
    return;
  }
  if (searchClosePending) clearSearchAndClosePanel(true);
  else stopPanelFrameMotion();
  if (draftingSearch) updateBrowse();
  dismissSearchExtras();
  liveSearchMatches.replaceChildren();
  searchBeforePlace = undefined;
  dismissDroppedPin();
  clearAreaTrail();
  if (view !== 'explore' || resultsPanel.hidden) switchView('explore');
  clearTimeout(searchTimer);
  byId('place-detail').hidden = true;
  syncSearchPanelToggle();
  const query = searchInput.value.trim();
  if (query) rememberSearch({ query });
  void runExplore(true, hasFullResults(), false, true);
});
routeForm.addEventListener('submit', (event) => { event.preventDefault(); void runDirections(); });
routeForm.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement;
  const modeChanged = input.name === 'mode';
  const avoidChanged = input.name === 'drive-avoid';
  const preferenceChanged = input.name === 'route-preference' || input.name === 'transit-service' || avoidChanged;
  if (!modeChanged && !preferenceChanged && event.target !== routeDate && event.target !== routeTiming) return;
  if (avoidChanged) {
    saveDriveAvoid(
      [...routeForm.querySelectorAll<HTMLInputElement>('input[name="drive-avoid"]:checked')]
        .map((choice) => choice.value as DriveAvoidOption),
    );
  }
  if (event.target === routeTiming) syncRouteTiming();
  if (modeChanged) updateRouteStops();
  if (planSelectedEndpoints()) return;
  resetRoute();
  routeStatus.textContent = '';
});
const optionsToggle = byId('route-options-toggle');
function showRouteOptions(open: boolean, moveFocus = true) {
  closeRouteSuggestions();
  optionsToggle.setAttribute('aria-expanded', String(open));
  byId('route-options').hidden = !open;
  if (moveFocus) (open ? byId('route-options-close') : optionsToggle).focus({ preventScroll: true });
}
optionsToggle.addEventListener('click', () => showRouteOptions(optionsToggle.getAttribute('aria-expanded') !== 'true'));
byId('route-options-close').addEventListener('click', () => showRouteOptions(false));
function bindRouteInput(side: Endpoint) {
  const input = routeInputs[side];
  input.addEventListener('focus', () => {
    showRouteSuggestions(side);
  });
  input.addEventListener('click', () => {
    if (routeSuggestionSide !== side) showRouteSuggestions(side);
  });
  routeRow(side).querySelector('.route-search')!.addEventListener('click', () => {
    input.focus();
    if (routeSuggestionSide !== side) showRouteSuggestions(side);
  });
  input.addEventListener('input', () => {
    delete endpoints[side];
    resetRoute();
    routeStatus.textContent = '';
    showRouteSuggestions(side);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' || routeSuggestions.hidden) return;
    const next = routeLocation.hidden ? routePlaces.querySelector('button') : routeLocation;
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
}
bindRouteInput('from');
bindRouteInput('to');
bindRouteStop('from');
bindRouteStop('to');
routeAddStop.addEventListener('click', addRouteStop);
routeLocation.addEventListener('click', async () => {
  const side = routeSuggestionSide;
  const signal = currentRouteSuggestions?.signal;
  if (!side || !signal) return;
  routeLocation.disabled = true;
  try {
    const point = await deviceLocation();
    if (signal.aborted) return;
    if (point) chooseRoutePlace(side, pin(point, deviceLocationLabel));
    else routeSuggestionStatus.textContent = 'Could not find your location on the map.';
  } finally {
    if (!signal.aborted) routeLocation.disabled = false;
  }
});
byId('swap-route').addEventListener('click', () => {
  const sides = routeSides();
  const values = sides.map(routeFieldValue).reverse();
  sides.forEach((side, index) => writeRouteField(side, values[index]));
  editRouteStops();
  planSelectedEndpoints();
});
byId('zoom-in').addEventListener('click', () => mapView?.zoomIn());
byId('zoom-out').addEventListener('click', () => mapView?.zoomOut());
const editMapButton = byId<HTMLButtonElement>('edit-map');
editMapButton.hidden = !fullEditorEnabled;
editMapButton.addEventListener('click', () => closeMapMenu(() => openMapEditor()));
const addPlaceButton = byId<HTMLButtonElement>('add-place');
addPlaceButton.hidden = !addPlacesEnabled;
addPlaceButton.addEventListener('click', () => addMissingPlace());
byId('reset-map').addEventListener('click', () => {
  closeMapMenu();
  dismissDroppedPin();
  mapView?.reset();
});
// Bus stops show as pins alone unless the person turns their names on; the choice is remembered.
let stopNames = readLocal<boolean>('stop-names', false) === true;
function applyStopNames() {
  byId('toggle-stop-names').setAttribute('aria-pressed', String(stopNames));
  mapView?.showStopNames(stopNames);
}
byId('toggle-stop-names').addEventListener('click', () => {
  stopNames = !stopNames;
  storeLocal('stop-names', stopNames);
  applyStopNames();
});
applyStopNames();
themeSelect.value = themePreference;
themeSelect.addEventListener('change', () => {
  themePreference = themeSelect.value as Theme | 'system';
  storeLocal('theme', themePreference);
  applyTheme();
});
systemTheme.addEventListener('change', () => {
  if (themePreference === 'system') applyTheme();
});
const routeDistanceRadios = [...document.querySelectorAll<HTMLInputElement>('input[name="route-distance-units"]')];
function syncDistanceUnitControls(preference = readDistanceUnitPreference()) {
  distanceUnitsSelect.value = preference;
  for (const radio of routeDistanceRadios) radio.checked = radio.value === preference;
}
syncDistanceUnitControls();
distanceUnitsSelect.addEventListener('change', () => {
  saveDistanceUnitPreference(parseDistanceUnitPreference(distanceUnitsSelect.value));
});
for (const radio of routeDistanceRadios) {
  radio.addEventListener('change', () => {
    if (radio.checked) saveDistanceUnitPreference(parseDistanceUnitPreference(radio.value));
  });
}
onDistanceUnitsChange((_units, preference) => {
  syncDistanceUnitControls(preference);
  if (!measurePanel.hidden) drawMeasure();
  if (view === 'route' && activeJourney) chooseJourney?.(activeJourney, !byId('route-details').hidden);
  if (rankedResults.length && view === 'explore' && !resultsPanel.hidden) displayBrowseResults(rankedResults);
});
clockSwitch.checked = clock24h;
clockSwitch.addEventListener('change', () => {
  clock24h = clockSwitch.checked;
  storeLocal('clock-24h', clock24h);
  clock = clockFormat();
  datedClock = clockFormat(true);
  for (const node of document.querySelectorAll<HTMLTimeElement>('time[data-route-time], time[data-locality-time]')) {
    const end = node.dataset.routeTime;
    node.textContent = end ? journeyTimeRange(node.dateTime, end) : time(node.dateTime);
  }
  for (const hours of document.querySelectorAll<HTMLDetailsElement>('details[data-opening-hours]')) {
    renderHoursSchedule(hours, hours.dataset.openingHours!);
  }
  const now = new Date();
  for (const label of document.querySelectorAll<HTMLElement>('[data-opening-status]')) {
    const status = placeHours(label.dataset.openingStatus!, now, clock24h, zoneFromData(label.dataset.hoursZone));
    if (status) renderHoursStatus(label, status);
  }
  for (const label of document.querySelectorAll<HTMLElement>('[data-server-opening-status]')) {
    const server = JSON.parse(label.dataset.serverOpeningStatus!) as ServerOpenState;
    const status = serverHoursStatus(server, now, clock24h, zoneFromData(label.dataset.hoursZone));
    if (status) renderHoursStatus(label, status);
  }
});
byId('locate').addEventListener('click', async () => {
  if (!navigator.geolocation) { showMapStatus('Location is unavailable in this browser.', { dismissible: true, autoHideMs: 6000 }); return; }
  try {
    if (mapView) cancelInitialLocationCentering();
    updateDeviceLocation(await readDeviceLocation(7000));
    if (!devicePoint) { showMapStatus('Your location is outside the map.', { dismissible: true, autoHideMs: 6000 }); return; }
    showMapStatus('');
    mapView?.centerOn(devicePoint);
    if (view === 'route') {
      chooseRoutePlace(routeSuggestionSide ?? 'from', pin(devicePoint, deviceLocationLabel));
    }
  } catch {
    showMapStatus('Could not read your location. Check browser permissions.', { dismissible: true, autoHideMs: 6000 });
  }
});
window.addEventListener('keydown', (event) => {
  if (shortcutsDialog.open) {
    if (matchKeyboardShortcut(event) === 'help') {
      event.preventDefault();
      shortcutsDialog.close();
    }
    return;
  }
  if (mapMenu.open) {
    if (matchKeyboardShortcut(event) === 'toggle-menu') {
      event.preventDefault();
      closeMapMenu();
    }
    return;
  }
  if (dialogOpen(document)) return;
  if (!recentSearchPanel.hidden && recentSearchPanel.contains(document.activeElement)
    && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
    focusRecentSearchInput();
  }
  // The full map editor makes the app behind it inert and handles its own Escape; leave the panels behind it alone.
  if (resultsPanel.closest('[inert]')) return;
  if (event.key === 'Escape' && byId('map-details-panel').hidden && !contextMenu.isOpen()) {
    const boardBack = resultsPanel.querySelector<HTMLButtonElement>('.place-detail[data-tab="departures"]:not([hidden]) .detail-back');
    if (closeNearbyChooser(true)) {
      event.preventDefault();
      return;
    }
    if (!searchDropdown.hidden) {
      event.preventDefault();
      searchDropdownRequested = false;
      syncSearchExtras();
      searchInput.focus({ preventScroll: true });
      return;
    }
    if (!weatherPanel.hidden && searchDock.contains(document.activeElement)) {
      event.preventDefault();
      searchInput.focus({ preventScroll: true });
      dismissSearchExtras();
      return;
    }
    if (finishPlaceLoading) {
      event.preventDefault();
      cancelPlaceSelection();
      return;
    }
    if (!measurePanel.hidden) {
      event.preventDefault();
      stopMeasuring(true);
    }
    else if (!droppedPin.hidden) {
      event.preventDefault();
      dismissDroppedPin(true);
    }
    else if (!resultsPanel.hidden) {
      event.preventDefault();
      if (view === 'route') {
        if (routeSuggestionSide) closeRouteSuggestions();
        else if (!byId('route-details').hidden) returnToJourneys?.();
        else closeDirections();
      } else if (boardBack) {
        boardBack.click();
      } else if (!closePlaceDetail()) {
        if (view === 'saved' || view === 'recents') clearSearchAndClosePanel();
        else closeSearchPanel();
        const toggle = byId('panel-toggle');
        (toggle.getClientRects().length ? toggle : searchInput).focus();
      }
    }
    return;
  }
  const action = matchKeyboardShortcut(event);
  if (!action) return;
  event.preventDefault();
  switch (action) {
    case 'help':
      shortcutsDialog.showModal();
      break;
    case 'search':
      switchView('explore');
      searchInput.focus();
      break;
    case 'toggle-menu':
      closeNearbyChooser();
      mapMenu.showModal();
      for (const button of menuButtons) button.setAttribute('aria-expanded', 'true');
      break;
    case 'toggle-panel':
      if (!panelEdgeToggle.hidden) panelEdgeToggle.click();
      else setPanelOpen(resultsPanel.hidden);
      break;
    case 'locate':
      byId<HTMLButtonElement>('locate').click();
      break;
    case 'share': {
      const url = (view === 'route' && directionsLink())
        || (selected && !byId('place-detail').hidden ? placeLink(selected) : location.href);
      void copyToClipboard(url, 'Copy this map link');
      break;
    }
    case 'directions':
      if (view === 'route' && !resultsPanel.hidden) addRouteStop();
      else void openDirections(selected && !byId('place-detail').hidden ? selected : undefined);
      break;
    case 'layer-satellite':
      mapLayers.toggleSatellite();
      break;
    case 'layer-transit':
      mapLayers.toggleLayer('transit');
      break;
    case 'layer-biking':
      mapLayers.toggleLayer('biking');
      break;
    case 'layer-terrain':
      mapLayers.toggleLayer('terrain');
      break;
  }
});

/**
 * Where to open the map. With location allowed it opens where the person last was, as Google Maps does, so the map
 * doesn't start on a whole continent and then rush in. With no position kept yet, it waits a moment for one.
 */
async function chooseStartView(): Promise<StartView | undefined> {
  const sharedView = parseMapHash(location.hash);
  if (sharedView && onMap(sharedView.center)) return sharedView;
  const allowed = (await locationPermission)?.state === 'granted';
  const remembered = startView(allowed);
  if (remembered || !allowed || !navigator.geolocation) return remembered;
  const coords = await new Promise<GeolocationCoordinates | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(undefined), 1500);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => { clearTimeout(timer); resolve(coords); },
      () => { clearTimeout(timer); resolve(undefined); },
      { timeout: 1500, maximumAge: Infinity },
    );
  });
  if (coords) updateDeviceLocation(coords);
  return startView(true);
}

async function startMap() {
  const finish = beginSearchLoading();
  showMapStatus(onlineBasemap ? 'Loading the ' + onlineBasemap.name + ' map…' : 'Loading the map…');
  void loadAreas();
  const start = await chooseStartView();
  const container = byId('map');
  container.addEventListener('pointerdown', cancelInitialLocationCentering, { capture: true, once: true });
  container.addEventListener('wheel', cancelInitialLocationCentering, { capture: true, passive: true, once: true });
  container.addEventListener('keydown', (event) => {
    if (event.key.startsWith('Arrow') || ['+', '=', '-'].includes(event.key)) cancelInitialLocationCentering();
  }, { capture: true });
  for (const id of ['zoom-in', 'zoom-out', 'reset-map']) {
    byId(id).addEventListener('click', cancelInitialLocationCentering, { once: true });
  }
  const hover = createPlaceHover({
    shell: container.parentElement!,
    searchDock,
    showDetails(place, keyboard) {
      if (!selected || !samePlace(selected, place) || !visiblePlaceDetail()) clickMap(place.point, place, false, keyboard);
    },
    directionsTo,
    saveButton: (place, notice) => savePlaceButton(place, notice, true),
    openingHoursLabel,
    // While the pointer rests on a city's name, look its boundary up, so one click opens it at once.
    prefetch(place) {
      if (isNameOnly(place)) void areaForPlace(place).then((area) => area ?? remoteArea(place)).catch(() => undefined);
    },
  });
  hoverPreview = hover;
  const click: MapClick = (point, place, keyboard) => {
    hover.hide();
    // A press that closes the right-click menu only closes it, as on Google Maps.
    if (contextMenu.swallowsClick()) return;
    if (!measurePanel.hidden) {
      measureClosed = false;
      measurePoints = [...measurePoints, point];
      drawMeasure();
      return;
    }
    clickMap(point, place, true, keyboard);
  };
  try {
    const { createMap } = await import('./map-view');
    mapView = createMap(theme, click, hover, start);
    pushSavedPins();
    container.dataset.renderer = 'webgl';
  } catch (error) {
    console.warn('Wayline is switching to the 2D map.', error);
    showMapStatus('Loading the 2D map…');
    try {
      const { createCanvasMap } = await import('./canvas-map');
      const initialTheme = theme;
      mapView = await createCanvasMap(initialTheme, click, hover, start);
      if (theme !== initialTheme) mapView.setTheme(theme);
      pushSavedPins();
      container.dataset.renderer = 'canvas';
    } catch (fallbackError) {
      console.error('Wayline could not start the 2D map.', fallbackError);
      showMapStatus('The map could not load. Reload the page or check that the map data is available.');
      finish();
      return;
    }
  }
  window.__waylineRenderer = container.dataset.renderer === 'webgl' ? 'maplibre' : 'leaflet';
  window.__waylineReady = async () => {
    await document.fonts.ready;
    if (window.__waylineRenderer === 'maplibre') await mapView?.waitUntilIdle?.();
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  };
  const scale = container.querySelector('.map-scale-bar');
  if (scale) byId('map-scale').replaceChildren(scale);
  watchMapMenuGestures(container, ({ x, y, keyboard }) => openMapContextMenu(x, y, keyboard));
  setupLiveTransit(mapView);
  setupIndoorMap(mapView);
  mapLayers.attach();
  mapView.onMoveEnd(() => mapLayers.moved());
  mapView.showStopNames(stopNames);
  mapView.onMoveEnd(refreshBrowseArea);
  mapView.onMoveEnd(refreshAreaWeather);
  mapView.onMoveEnd(() => { if (mapView) saveView(mapView.center(), mapView.browseViewport().zoom); });
  syncResultPins();
  syncSearchArea();
  mapView.setLocation(devicePoint);
  if (view === 'route' && activeJourney) drawJourneyOnMap();
  else {
    if (selectedArea) mapView.showArea(selectedArea);
    else if (selected && !isNameOnly(selected)) {
      mapView.mark(selected.point, true, selected.id.startsWith('pin:') ? undefined : selected);
    }
    if (selected && isNameOnly(selected)) mapView.selectTitle(selected);
  }
  mapView.whenReady(() => {
    finish();
    window.addEventListener('popstate', () => { void restoreAddress(); });
    const opened = parseAddress(location.hash);
    if (opened.camera && onMap(opened.camera.center)) cancelInitialLocationCentering();
    if (parseRouteLink(location.hash)) void openSharedRoute();
    else if (opened.panel.kind !== 'none' && !selected && !finishPlaceLoading && view === 'explore') {
      void showAddressPanel(opened.panel, !opened.camera);
    }
    openEditorFromAddress();
    const panelWatch = new MutationObserver(scheduleAddressSync);
    panelWatch.observe(resultsPanel, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
    panelWatch.observe(droppedPin, { attributes: true, attributeFilter: ['hidden'] });
    mapView?.onMoveEnd(scheduleAddressSync);
    scheduleAddressSync();
    mapReadyForLocation = true;
    centerOnInitialLocation();
    if (draftingSearch || view !== 'explore' || !byId('place-detail').hidden || categoryViewport) return;
    if (activeBrowse) void runExplore(false, true);
    if (submittedSearch && explorePins.length) frameBrowseResults(explorePins);
  });
}
setupTooltips(byId('control-tooltip'));
showTheme();
const rememberedAvoid = new Set(readDriveAvoid());
for (const input of routeForm.querySelectorAll<HTMLInputElement>('input[name="drive-avoid"]')) {
  input.checked = rememberedAvoid.has(input.value as DriveAvoidOption);
}
updateRouteStops();
setPanelOpen(true);
if ('ResizeObserver' in window) {
  const app = byId('app');
  const footer = app.querySelector<HTMLElement>('.map-footer')!;
  const observer = new ResizeObserver(() => {
    app.style.setProperty('--panel-height', resultsPanel.offsetHeight + 'px');
    app.style.setProperty('--map-footer-height', footer.offsetHeight + 'px');
  });
  observer.observe(resultsPanel);
  observer.observe(footer);
}
if (!onlineBasemap) setupOffline();
syncRouteTiming();
setupChipScroll(byId('category-bar'), byId('category-list'), byId('category-previous'), byId('category-next'));
setupChipScroll(byId('browse-filter-bar'), byId('browse-filters'), byId('filter-previous'), byId('filter-next'));
void startMap();
void watchSharedLocation();
