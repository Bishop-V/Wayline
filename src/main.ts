import './style.css';
import {
  Accessibility, ArrowUpDown, Bookmark, Bike, BusFront, CarFront, Check, ChevronDown, Clock, Coffee, Compass, Copy, Download,
  ExternalLink, Footprints, Globe, Info, Layers, LocateFixed, MapPin, Menu, Minus, Moon, PanelLeftClose, PanelLeftOpen, Phone, Plus, Radar,
  RotateCcw, Route, Search, Share2, Sun, TrainFront, TramFront, Trees, Utensils, X, createIcons,
} from 'lucide';
import region from '../config/region.json';
import type { MapView } from './map-renderer';
import { asset, photoAsset, showMapStatus, supportedPoint } from './region';
import type { Theme } from './map-style';
import { decodeLine, departures, geocode, plan } from './motis';
import type { Journey, Mode } from './motis';
import { setupOffline } from './offline';
import { setupLiveTransit } from './live-transit';
import {
  categories, findPlaceByReference, kindLabel, nearbyPlaces, normalize, osmFeature, parseCoordinates, pin,
  placeDetails, placePhoto, placeReference, samePlace, searchPlaces,
} from './places';
import type { Category, Place, Point } from './places';
import { poiIcon } from './poi-symbols';
import { originalReviewUrl, placeReviews, reviewLicenses, reviewPlaceUrl } from './reviews';

const icons = {
  Accessibility, ArrowUpDown, Bookmark, Bike, BusFront, CarFront, Check, ChevronDown, Clock, Coffee, Compass, Copy, Download,
  ExternalLink, Footprints, Globe, Info, Layers, LocateFixed, MapPin, Menu, Minus, Moon, PanelLeftClose, PanelLeftOpen, Phone, Plus, Radar,
  RotateCcw, Route, Search, Share2, Sun, TrainFront, TramFront, Trees, Utensils, X,
};
const drawIcons = () => createIcons({ icons });
function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}
function element<T extends keyof HTMLElementTagNameMap>(tag: T, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
function icon(name: string) {
  const mark = element('i');
  mark.dataset.lucide = name;
  return mark;
}
function action(text: string, glyph: string, click: () => void, className = '') {
  const button = element('button', className);
  button.type = 'button';
  button.append(icon(glyph), document.createTextNode(text));
  button.addEventListener('click', click);
  return button;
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
function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

type View = 'explore' | 'route' | 'saved';
type Endpoint = 'from' | 'to';
const views: View[] = ['explore', 'route', 'saved'];
const searchInput = byId<HTMLInputElement>('search-input');
const routeForm = byId<HTMLFormElement>('route-form');
const exploreStatus = byId('explore-status');
const routeStatus = byId('route-status');
const savedStatus = byId('saved-status');
const resultsPanel = byId('results-panel');
const searchArea = byId('search-area');
const mapMenu = byId<HTMLDialogElement>('map-menu');
const menuButton = byId('menu-button');
const about = byId<HTMLDialogElement>('about');
const sidebar = byId('map-sidebar');
const showSidebar = byId<HTMLInputElement>('show-sidebar');
const routeInputs = { from: byId<HTMLInputElement>('route-from'), to: byId<HTMLInputElement>('route-to') };
const routeDate = byId<HTMLInputElement>('route-date');
const endpoints: Partial<Record<Endpoint, Place>> = {};
let saved = readLocal<Place[]>('saved', []);
let theme: Theme = readLocal<Theme>('theme', 'light') === 'dark' ? 'dark' : 'light';
let view: View = 'explore';
let picking: Endpoint | undefined;
let currentSearch: AbortController | undefined;
let currentRoute: AbortController | undefined;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let selected: Place | undefined;
let shareRequest = 0;
let activeCategory: Category | undefined;
let categoryCenter: Point | undefined;
let explorePins: Place[] = [];
let mapView: MapView | undefined;
let activeJourney: Journey | undefined;

function clearPick() {
  picking = undefined;
  document.documentElement.classList.remove('picking');
  for (const button of document.querySelectorAll('[data-endpoint]')) button.setAttribute('aria-pressed', 'false');
}
function setPanelOpen(open: boolean) {
  resultsPanel.hidden = !open;
  byId('app').dataset.panelOpen = String(open);
  const toggle = byId('panel-toggle');
  const label = open ? 'Hide panel' : 'Show panel';
  toggle.title = label;
  toggle.setAttribute('aria-label', label);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.replaceChildren(icon(open ? 'panel-left-close' : 'panel-left-open'));
  for (const item of views) {
    const tab = byId('tab-' + item);
    tab.classList.toggle('active', open && item === view);
    tab.setAttribute('aria-pressed', String(open && item === view));
  }
  drawIcons();
}
function syncResultPins() {
  const places = view === 'explore' ? explorePins : view === 'saved' ? saved : [];
  mapView?.setResultPins(places.filter((place) => supportedPoint(place.point)));
}
function switchView(next: View) {
  const changed = next !== view;
  view = next;
  clearPick();
  for (const item of views) {
    byId('view-' + item).hidden = item !== next;
  }
  if (next !== 'explore') searchArea.hidden = true;
  if (next === 'saved') renderSaved();
  setPanelOpen(true);
  if (changed) resultsPanel.scrollTop = 0;
  syncResultPins();
}
function showTheme() {
  const root = document.documentElement;
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--panel').trim());
  const button = byId('toggle-theme');
  button.firstElementChild?.replaceWith(icon(theme === 'dark' ? 'sun' : 'moon'));
  button.title = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  button.setAttribute('aria-pressed', String(theme === 'dark'));
  drawIcons();
}
function renderRows(list: HTMLElement, places: Place[], choose: (place: Place) => void) {
  list.replaceChildren(...places.map((place) => {
    const row = element('li');
    const button = element('button', 'result-row');
    button.type = 'button';
    const visual = element('span', 'result-icon');
    visual.append(poiIcon(place.kind));
    const label = element('span', 'result-label');
    label.append(element('strong', '', place.name), element('small', '', place.area || kindLabel(place)));
    button.append(visual, label);
    button.addEventListener('click', () => choose(place));
    row.append(button);
    return row;
  }));
  drawIcons();
}
function renderSaved() {
  savedStatus.textContent = saved.length ? '' : 'Save a place from its details to find it here.';
  const current = selected;
  if (current && !saved.some((place) => samePlace(place, current))) byId('saved-detail').hidden = true;
  renderRows(byId('saved-list'), saved, (place) => selectPlace(place));
}
function formatPoint(point: Point) {
  return point[1].toFixed(5) + ', ' + point[0].toFixed(5);
}
async function share(place: Place, button: HTMLButtonElement) {
  const url = new URL(location.href);
  url.search = '';
  const [lon, lat] = place.point;
  const params = new URLSearchParams({ pin: lat.toFixed(6) + ',' + lon.toFixed(6) });
  const reference = placeReference(place);
  if (reference) params.set('place', reference);
  url.hash = params.toString();
  try {
    await navigator.clipboard.writeText(url.href);
    button.replaceChildren(icon('check'), document.createTextNode('Copied'));
    drawIcons();
  } catch {
    window.prompt('Copy this map link', url.href);
  }
}

function websiteUrl(value?: string) {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'https:' || url.protocol === 'http:') return url;
  } catch { return; }
}

function addDetailRow(list: HTMLElement, glyph: string, label: string | HTMLElement, href?: string) {
  const row = element('li', 'detail-info-row');
  const item = typeof label === 'string' ? element(href ? 'a' : 'span', '', label) : label;
  if (item instanceof HTMLAnchorElement && href) {
    item.href = href;
    if (href.startsWith('http')) {
      item.target = '_blank';
      item.rel = 'noopener noreferrer';
    }
  }
  row.append(icon(glyph), item);
  list.append(row);
}

async function renderPlacePhoto(heading: HTMLElement, place: Place) {
  const photo = await placePhoto(place);
  if (!photo || !heading.isConnected || !/^[a-f0-9]{20}\.(jpg|png|webp|gif)$/.test(photo.file)) return;
  const source = websiteUrl(photo.source);
  if (source?.origin !== 'https://commons.wikimedia.org') return;
  const figure = element('figure', 'detail-photo');
  const image = element('img');
  image.alt = place.name;
  image.decoding = 'async';
  const credit = element('figcaption', '', photo.author ? photo.author + ' · ' : '');
  const license = websiteUrl(photo.licenseUrl);
  if (license?.origin === 'https://creativecommons.org') {
    const link = element('a', '', photo.license);
    link.href = license.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    credit.append(link);
  } else {
    credit.append(photo.license);
  }
  const file = element('a', '', 'Wikimedia Commons');
  file.href = source.href;
  file.target = '_blank';
  file.rel = 'noopener noreferrer';
  credit.append(' · ', file);
  figure.append(image, credit);
  image.addEventListener('load', () => {
    if (image.naturalHeight > image.naturalWidth) figure.classList.add('detail-photo-portrait');
    if (heading.isConnected) heading.before(figure);
  }, { once: true });
  image.src = photoAsset(photo.file);
}

function reviewLink(label: string, href: string) {
  const link = element('a', '', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

async function renderPlaceReviews(section: HTMLElement, place: Place) {
  const url = reviewPlaceUrl(place);
  if (!url) return;
  const heading = element('div', 'detail-reviews-heading');
  heading.append(element('h3', '', 'Reviews'), reviewLink('Add a review on Mangrove', url));
  const content = element('div');
  section.replaceChildren(heading, content);
  section.hidden = false;
  try {
    const reviews = await placeReviews(place);
    if (!reviews.length) {
      content.append(element('p', 'muted', 'No reviews in the local map.'));
      return;
    }
    const list = element('ul', 'detail-review-list');
    for (const review of reviews) {
      const item = element('li');
      const author = element('strong', '', review.nickname || 'Mangrove reviewer');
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
      credit.append(reviewLink('Original on Mangrove', originalReviewUrl(review.signature)), ' · ', reviewLink(license.name, license.url));
      item.append(credit);
      list.append(item);
    }
    content.append(list);
  } catch {
    content.append(element('p', 'muted', 'Local reviews are unavailable.'));
  }
}

function renderDetail(place: Place, returnFocus?: HTMLElement) {
  const detail = byId(view === 'saved' ? 'saved-detail' : 'place-detail');
  const title = element('h2', '', place.name);
  title.id = detail.id + '-title';
  detail.setAttribute('role', 'region');
  detail.setAttribute('aria-labelledby', title.id);
  const heading = element('div', 'detail-heading');
  const kind = element('p', 'detail-kind');
  kind.append(poiIcon(place.kind), kindLabel(place));
  if (place.network) kind.append(' · ' + place.network);
  heading.append(title, kind);
  const toolbar = element('div', 'detail-toolbar');
  const close = action('', 'x', () => {
    detail.hidden = true;
    const fallback = sidebar.hidden ? menuButton : byId('tab-' + view);
    const focus = returnFocus?.isConnected && returnFocus.getClientRects().length ? returnFocus : fallback;
    focus.focus({ preventScroll: true });
  }, 'icon-button close-detail');
  close.setAttribute('aria-label', 'Close details');
  close.title = 'Close details';
  toolbar.append(close);
  const actions = element('div', 'detail-actions');
  let isSaved = saved.some((item) => samePlace(item, place));
  const save = action(isSaved ? 'Saved' : 'Save', 'bookmark', () => {
    const next = isSaved ? saved.filter((item) => !samePlace(item, place)) : [...saved, place];
    if (!storeLocal('saved', next)) {
      notice.textContent = 'This browser could not store the place.';
      return;
    }
    saved = next;
    isSaved = !isSaved;
    save.setAttribute('aria-pressed', String(isSaved));
    const label = save.lastChild;
    if (label) label.textContent = isSaved ? 'Saved' : 'Save';
    if (view === 'saved') {
      renderSaved();
      syncResultPins();
    }
  });
  save.setAttribute('aria-pressed', String(isSaved));
  const directions = action('Directions', 'route', () => {
    resetRoute();
    setEndpoint('to', place);
    switchView('route');
    routeInputs.from.focus();
  }, 'emphasis');
  const choices = element('div', 'detail-nearby');
  choices.id = detail.id + '-nearby';
  choices.hidden = true;
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', 'Nearby categories');
  const nearby = action('Nearby', 'radar', () => {
    choices.hidden = !choices.hidden;
    nearby.setAttribute('aria-expanded', String(!choices.hidden));
  });
  nearby.setAttribute('aria-expanded', 'false');
  nearby.setAttribute('aria-controls', choices.id);
  for (const key of Object.keys(categories) as Category[]) {
    const category = categories[key];
    choices.append(action(category.title, category.icon, () => {
      switchView('explore');
      byId('place-detail').hidden = true;
      searchInput.value = '';
      updateCategories(key);
      document.querySelector<HTMLElement>('[data-category="' + key + '"]')?.focus();
      void runExplore(false, place);
    }));
  }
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
  const notice = element('p', 'muted detail-notice');
  notice.setAttribute('role', 'status');
  const info = element('ul', 'detail-info');
  addDetailRow(info, 'map-pin', place.address || formatPoint(place.point));
  if (place.openingHours === '24/7') addDetailRow(info, 'clock', 'Open 24 hours');
  else if (place.openingHours) {
    const hours = element('details', 'detail-hours');
    const summary = element('summary', '', 'Opening hours');
    summary.append(icon('chevron-down'));
    const schedule = place.openingHours.includes('"') ? place.openingHours : place.openingHours.replace(/;\s*/g, '\n');
    hours.append(summary, element('p', '', schedule));
    addDetailRow(info, 'clock', hours);
  }
  const website = websiteUrl(place.website);
  if (website) addDetailRow(info, 'globe', website.hostname.replace(/^www\./, ''), website.href);
  if (place.phone) {
    const phone = place.phone.replace(/[^\d+]/g, '');
    addDetailRow(info, 'phone', place.phone, /^\+?\d+$/.test(phone) ? 'tel:' + phone : undefined);
  }
  if (place.operator && place.operator !== place.network) addDetailRow(info, 'info', 'Operated by ' + place.operator);
  const wheelchair = { yes: 'Wheelchair accessible', limited: 'Limited wheelchair access', no: 'No wheelchair access' } as const;
  if (place.wheelchair === 'yes' || place.wheelchair === 'limited' || place.wheelchair === 'no') {
    addDetailRow(info, 'accessibility', wheelchair[place.wheelchair]);
  }
  const issues = element('a', 'osm-link', 'Report a map issue');
  const note = new URL('/note/new', openMap);
  note.hash = 'map=17/' + place.point[1] + '/' + place.point[0];
  issues.href = note.href;
  issues.target = '_blank';
  issues.rel = 'noopener noreferrer';
  const links = element('div', 'osm-links');
  links.append(osm, issues);
  detail.replaceChildren(toolbar, heading, actions, choices);
  if (place.description) detail.append(element('p', 'detail-description', place.description));
  detail.append(info, notice);
  if ((categories.transit.kinds as readonly string[]).includes(place.kind)) {
    const board = element('div', 'departures');
    const output = element('div');
    const load = action('Next departures', 'tram-front', () => {
      load.disabled = true;
      output.textContent = 'Loading departures…';
      void departures(place).then((rows) => {
        if (!rows.length) {
          output.textContent = 'No upcoming departures near this stop.';
          return;
        }
        const list = element('ul');
        for (const row of rows) {
          const line = element('li');
          const label = [row.routeShortName || legName[row.mode], row.headsign].filter(Boolean).join(' · ');
          line.append(element('span', '', label), element('strong', '', time(row.place.departure)));
          list.append(line);
        }
        output.replaceChildren(list, element('p', 'muted', rows.some((row) => row.realTime) ? 'Includes real-time departures.' : 'Scheduled departures within 100 metres.'));
      }).catch((error) => { output.textContent = message(error); })
        .finally(() => { load.disabled = false; });
    });
    output.setAttribute('aria-live', 'polite');
    board.append(load, output);
    detail.append(board);
  }
  const reviews = element('section', 'detail-reviews');
  reviews.hidden = true;
  detail.append(reviews, links);
  detail.hidden = false;
  drawIcons();
  void renderPlacePhoto(heading, place);
  void renderPlaceReviews(reviews, place);
  return detail;
}
function selectPlace(place: Place, fly = true) {
  shareRequest++;
  selected = place;
  setPanelOpen(true);
  const active = document.activeElement;
  const returnFocus = active instanceof HTMLElement && active.matches('button, input')
    && !active.closest('.place-detail') ? active : undefined;
  const detail = renderDetail(place, returnFocus);
  resultsPanel.scrollTop = 0;
  detail.querySelector<HTMLButtonElement>('.close-detail')?.focus({ preventScroll: true });
  const selectedView = view;
  void placeDetails(place).then((record) => {
    if (record !== place && selected === place && view === selectedView && !detail.hidden) {
      const restoreFocus = detail.contains(document.activeElement);
      selected = record;
      renderDetail(record, returnFocus);
      if (restoreFocus) detail.querySelector<HTMLButtonElement>('.close-detail')?.focus({ preventScroll: true });
      mapView?.mark(record.point, false, record);
    }
  });
  mapView?.mark(place.point, fly, place.id.startsWith('pin:') ? undefined : place);
}

async function openSharedPlace() {
  const request = ++shareRequest;
  const previousView = view;
  const params = new URLSearchParams(location.hash.slice(1));
  const reference = params.get('place');
  const fallback = parseCoordinates(params.get('pin') ?? '');
  const match = reference ? await findPlaceByReference(reference).catch(() => undefined) : undefined;
  const place = match && supportedPoint(match.point) ? match : fallback;
  if (request !== shareRequest || previousView !== view || !place || !supportedPoint(place.point)) return;
  if (view !== 'explore') switchView('explore');
  selectPlace(place);
}
function setEndpoint(side: Endpoint, place: Place) {
  endpoints[side] = place;
  routeInputs[side].value = place.kind === 'Coordinates' ? formatPoint(place.point) : place.name;
}
function clickMap(point: Point, place?: Place) {
  if (picking) {
    resetRoute();
    setEndpoint(picking, pin(point));
    selected = undefined;
    mapView?.mark(point, false);
    clearPick();
    routeStatus.textContent = 'Map point selected.';
    return;
  }
  if (view !== 'explore' && (view !== 'saved' || !place || !saved.some((item) => samePlace(item, place)))) switchView('explore');
  selectPlace(place ?? pin(point), Boolean(place));
}
function biasPoint(): Point {
  return mapView?.center() ?? [region.center[0], region.center[1]];
}
function updateCategories(active?: Category) {
  activeCategory = active;
  categoryCenter = undefined;
  searchArea.hidden = true;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-category]')) {
    button.setAttribute('aria-pressed', String(button.dataset.category === active));
  }
}
function displayPlaces(heading: string, result: Place[]) {
  const title = byId('place-heading');
  title.textContent = heading;
  title.hidden = !heading;
  explorePins = activeCategory || searchInput.value.trim() ? result : [];
  renderRows(byId('place-list'), result, (place) => selectPlace(place));
  if (view === 'explore') syncResultPins();
}
function showSearchArea() {
  if (view !== 'explore' || !activeCategory || !categoryCenter) return;
  const center = biasPoint();
  searchArea.hidden = Math.hypot(center[0] - categoryCenter[0], center[1] - categoryCenter[1]) < 0.005;
}
async function runExplore(submit = false, around?: Place) {
  currentSearch?.abort();
  const controller = new AbortController();
  currentSearch = controller;
  const query = searchInput.value.trim();
  exploreStatus.textContent = submit && query ? 'Searching…' : '';
  try {
    if (activeCategory) {
      const center = around?.point ?? biasPoint();
      const result = await nearbyPlaces(activeCategory, center);
      if (controller.signal.aborted || !activeCategory) return;
      categoryCenter = center;
      const category = categories[activeCategory];
      displayPlaces(around ? category.title + ' near ' + around.name : category.label, result);
      showSearchArea();
      if (!result.length) exploreStatus.textContent = 'Try moving the map to another area.';
      return;
    }
    if (!query) {
      displayPlaces('', []);
      return;
    }
    const coordinates = parseCoordinates(query);
    if (coordinates) {
      if (!supportedPoint(coordinates.point)) {
        displayPlaces('Search results', []);
        exploreStatus.textContent = 'These coordinates are outside the Calgary map.';
        return;
      }
      displayPlaces('Search results', [coordinates]);
      exploreStatus.textContent = '';
      if (submit) selectPlace(coordinates);
      return;
    }
    let result = await searchPlaces(query, biasPoint()).catch(() => []);
    if (submit) {
      const remote = await geocode(query, biasPoint(), controller.signal).catch(() => []);
      if (remote.length) result = await Promise.all(remote.map(placeDetails));
    }
    if (controller.signal.aborted) return;
    displayPlaces('Search results', result);
    exploreStatus.textContent = result.length ? '' : submit ? 'No matching places or addresses.' : 'Press Enter to search addresses.';
  } catch (error) {
    if (!controller.signal.aborted) exploreStatus.textContent = message(error);
  }
}

const mode = () => new FormData(routeForm).get('mode') as Mode;
const minutes = (seconds: number) => Math.max(1, Math.round(seconds / 60)) + ' min';
const distance = (metres: number) => metres >= 1000 ? (metres / 1000).toFixed(1) + ' km' : Math.round(metres) + ' m';
const time = (value: string) => new Intl.DateTimeFormat('en-CA', { hour: 'numeric', minute: '2-digit', timeZone: region.timeZone }).format(new Date(value));
const legName: Record<string, string> = { WALK: 'Walk', BIKE: 'Cycle', CAR: 'Drive', TRAM: 'CTrain', BUS: 'Bus', RAIL: 'Train' };
const zonedDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: region.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
function departure(value: string) {
  if (!value) return '';
  const compare = (utc: number) => zonedDate.format(new Date(utc)).replace(' ', 'T');
  const desired = Date.parse(value + ':00Z');
  let instant = desired;
  for (let attempt = 0; attempt < 3; attempt++) {
    const local = compare(instant);
    if (local === value) return new Date(instant).toISOString();
    instant += desired - Date.parse(local + ':00Z');
  }
  throw new Error('Choose a valid Calgary departure time.');
}
function renderJourneys(journeys: Journey[], currentMode: Mode) {
  const results = byId('route-results');
  results.replaceChildren();
  if (!journeys.length) {
    routeStatus.textContent = currentMode === 'TRANSIT' ? 'No scheduled trips found. Try another departure time.' : 'No route found between these points.';
    return;
  }
  const list = element('div', 'journeys');
  const detail = element('div', 'journey-detail');
  results.append(list, detail);
  journeys.forEach((journey, index) => {
    const button = element('button', 'journey');
    button.type = 'button';
    const label = element('strong', '', minutes(journey.duration));
    const total = journey.legs.reduce((sum, leg) => sum + (leg.distance ?? 0), 0);
    const summary = currentMode === 'TRANSIT'
      ? time(journey.startTime) + ' · ' + time(journey.endTime)
      : distance(total);
    button.append(label, element('span', '', summary));
    list.append(button);
    button.addEventListener('click', () => {
      for (const item of list.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
      renderLegs(detail, journey, currentMode);
      activeJourney = journey;
      selected = undefined;
      mapView?.setRoute(journey);
    });
    if (index === 0) queueMicrotask(() => {
      if (!button.isConnected) return;
      button.click();
      const panel = resultsPanel.getBoundingClientRect();
      const option = button.getBoundingClientRect();
      if (option.bottom > panel.bottom) resultsPanel.scrollTop += option.top - panel.top - 12;
    });
  });
}
function renderLegs(container: HTMLElement, journey: Journey, currentMode: Mode) {
  const list = element('ol', 'route-legs');
  for (const leg of journey.legs) {
    const item = element('li', 'route-leg');
    const name = [legName[leg.mode] ?? leg.mode, leg.routeShortName].filter(Boolean).join(' ');
    item.append(element('strong', '', name + ' · ' + minutes(leg.duration)));
    if (currentMode === 'TRANSIT') {
      item.append(element('p', '', time(leg.startTime) + ' ' + leg.from.name + ' – ' + time(leg.endTime) + ' ' + leg.to.name));
      if (leg.headsign) item.append(element('small', '', 'Toward ' + leg.headsign));
    }
    if (leg.steps?.length) {
      const details = element('details');
      details.append(element('summary', '', 'Turn-by-turn steps'));
      const steps = element('ol', 'steps');
      for (const step of leg.steps) {
        const direction = step.relativeDirection.toLowerCase().replaceAll('_', ' ');
        const text = [direction, step.streetName, step.distance ? distance(step.distance) : ''].filter(Boolean).join(' · ');
        steps.append(element('li', '', text));
      }
      details.append(steps);
      item.append(details);
    }
    list.append(item);
  }
  container.replaceChildren(list);
  if (currentMode === 'TRANSIT') container.append(element('p', 'muted', 'Scheduled times from the City of Calgary.'));
  container.append(action('Download GPX', 'download', () => saveJourney(journey, currentMode), 'journey-export'));
  drawIcons();
}
function saveJourney(journey: Journey, currentMode: Mode) {
  const segments = journey.legs.map((leg) => decodeLine(leg.legGeometry))
    .filter((line) => line.length > 1)
    .map((line) => '<trkseg>' + line.map(([lon, lat]) => '<trkpt lat="' + lat + '" lon="' + lon + '"/>').join('') + '</trkseg>');
  if (!segments.length) return;
  const file = new Blob([
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Wayline" xmlns="http://www.topografix.com/GPX/1/1">',
    '<metadata><name>Calgary route</name><desc>Map data from OpenStreetMap contributors. Transit shapes from the City of Calgary.</desc></metadata>',
    '<trk><name>Wayline Calgary route</name>' + segments.join('') + '</trk></gpx>',
  ], { type: 'application/gpx+xml' });
  const url = URL.createObjectURL(file);
  const link = element('a');
  link.download = 'wayline-calgary-' + currentMode.toLowerCase() + '.gpx';
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function resolveEndpoint(side: Endpoint, signal: AbortSignal) {
  const field = routeInputs[side].value.trim();
  const preset = endpoints[side] ?? parseCoordinates(field);
  if (preset) return preset;
  const local = await searchPlaces(field, biasPoint(), 1).catch(() => []);
  if (local[0] && normalize(local[0].name) === normalize(field)) return local[0];
  const matches = await geocode(field, biasPoint(), signal).catch(() => []);
  const match = matches[0] ?? local[0];
  if (!match) throw new Error('Could not find the ' + (side === 'from' ? 'start' : 'destination') + '. Try an address or a map point.');
  return match;
}
function resetRoute() {
  currentRoute?.abort();
  activeJourney = undefined;
  byId<HTMLButtonElement>('route-submit').disabled = false;
  byId('route-results').replaceChildren();
  mapView?.setRoute();
}
async function runDirections() {
  resetRoute();
  clearPick();
  const controller = new AbortController();
  currentRoute = controller;
  const currentMode = mode();
  const button = byId<HTMLButtonElement>('route-submit');
  button.disabled = true;
  routeStatus.textContent = 'Planning route…';
  try {
    const [from, to] = await Promise.all([resolveEndpoint('from', controller.signal), resolveEndpoint('to', controller.signal)]);
    if (controller.signal.aborted) return;
    if (![from, to].every((place) => supportedPoint(place.point))) throw new Error('Both endpoints must be in the Calgary map.');
    setEndpoint('from', from);
    setEndpoint('to', to);
    const result = await plan(from.point, to.point, currentMode, currentMode === 'TRANSIT' ? departure(routeDate.value) : '', controller.signal);
    if (controller.signal.aborted) return;
    routeStatus.textContent = '';
    renderJourneys(result, currentMode);
  } catch (error) {
    if (!controller.signal.aborted) routeStatus.textContent = message(error);
  } finally {
    if (!controller.signal.aborted) button.disabled = false;
  }
}

for (const tab of views) byId('tab-' + tab).addEventListener('click', () => {
  switchView(tab);
  if (tab === 'route') routeInputs.from.focus();
  else byId(tab === 'explore' ? 'place-detail' : 'saved-detail').hidden = true;
});
byId('panel-toggle').addEventListener('click', () => setPanelOpen(resultsPanel.hidden));
menuButton.addEventListener('click', () => {
  mapMenu.showModal();
  menuButton.setAttribute('aria-expanded', 'true');
});
mapMenu.addEventListener('close', () => menuButton.setAttribute('aria-expanded', String(mapMenu.open)));
showSidebar.checked = readLocal<boolean>('show-sidebar', true) !== false;
sidebar.hidden = !showSidebar.checked;
showSidebar.addEventListener('change', () => {
  sidebar.hidden = !showSidebar.checked;
  storeLocal('show-sidebar', showSidebar.checked);
});
for (const button of mapMenu.querySelectorAll<HTMLButtonElement>('[data-menu-target]')) {
  button.addEventListener('click', () => {
    const target = byId(button.dataset.menuTarget!);
    mapMenu.close();
    target.click();
    if (target.id === 'tab-explore' || target.id === 'tab-saved') (sidebar.hidden ? menuButton : target).focus();
  });
}
byId('about-button').addEventListener('click', () => {
  about.showModal();
  const provenance = byId('map-provenance');
  if (!provenance.hidden) return;
  void fetch(asset('provenance.json')).then(async (response) => {
    if (!response.ok) return;
    const { coverage, snapshot } = await response.json();
    const date = new Date(snapshot);
    const when = snapshot && Number.isFinite(+date) ? ' · OpenStreetMap snapshot ' + new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeZone: 'UTC' }).format(date) : '';
    provenance.textContent = coverage + when;
    provenance.hidden = false;
  }).catch(() => {});
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-category]')) {
  button.addEventListener('click', () => {
    switchView('explore');
    const category = button.dataset.category as Category;
    updateCategories(activeCategory === category ? undefined : category);
    byId('place-detail').hidden = true;
    searchInput.value = '';
    void runExplore();
  });
}
searchArea.addEventListener('click', () => { searchArea.hidden = true; void runExplore(); });
searchInput.addEventListener('input', () => {
  if (view !== 'explore' || resultsPanel.hidden) switchView('explore');
  updateCategories();
  byId('place-detail').hidden = true;
  currentSearch?.abort();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { void runExplore(); }, 90);
});
searchInput.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowDown' || view !== 'explore') return;
  const first = byId('place-list').querySelector('button');
  if (!first) return;
  event.preventDefault();
  byId('place-detail').hidden = true;
  setPanelOpen(true);
  first.focus();
});
byId('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (view !== 'explore' || resultsPanel.hidden) switchView('explore');
  clearTimeout(searchTimer);
  updateCategories();
  byId('place-detail').hidden = true;
  void runExplore(true);
});
routeForm.addEventListener('submit', (event) => { event.preventDefault(); void runDirections(); });
routeForm.addEventListener('change', (event) => {
  const transit = mode() === 'TRANSIT';
  byId('route-date-label').hidden = !transit;
  routeDate.hidden = !transit;
  if (event.target instanceof HTMLInputElement && event.target.name === 'mode'
    && byId('route-results').childElementCount && routeForm.checkValidity()) {
    void runDirections();
    return;
  }
  resetRoute();
  routeStatus.textContent = '';
});
for (const side of ['from', 'to'] as const) {
  routeInputs[side].addEventListener('input', () => { delete endpoints[side]; resetRoute(); });
}
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-endpoint]')) {
  button.addEventListener('click', () => {
    const endpoint = button.dataset.endpoint as Endpoint;
    const wasPicking = picking === endpoint;
    clearPick();
    if (!mapView || wasPicking) {
      routeStatus.textContent = mapView ? '' : 'The map is unavailable.';
      return;
    }
    picking = endpoint;
    button.setAttribute('aria-pressed', 'true');
    document.documentElement.classList.add('picking');
    routeStatus.textContent = 'Select a point on the map.';
  });
}
byId('swap-route').addEventListener('click', () => {
  [routeInputs.from.value, routeInputs.to.value] = [routeInputs.to.value, routeInputs.from.value];
  [endpoints.from, endpoints.to] = [endpoints.to, endpoints.from];
  resetRoute();
  routeStatus.textContent = '';
});
byId('zoom-in').addEventListener('click', () => mapView?.zoomIn());
byId('zoom-out').addEventListener('click', () => mapView?.zoomOut());
byId('reset-map').addEventListener('click', () => {
  mapMenu.close();
  mapView?.reset();
});
byId('toggle-trains').addEventListener('click', () => {
  if (!mapView) return;
  const button = byId('toggle-trains');
  const visible = button.getAttribute('aria-pressed') !== 'true';
  button.setAttribute('aria-pressed', String(visible));
  byId('train-legend').hidden = !visible;
  mapView.showTrains(visible);
});
byId('toggle-theme').addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  storeLocal('theme', theme);
  showTheme();
  mapView?.setTheme(theme);
});
byId('locate').addEventListener('click', () => {
  if (!navigator.geolocation) { showMapStatus('Location is unavailable in this browser.'); return; }
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    const point: Point = [coords.longitude, coords.latitude];
    if (!supportedPoint(point)) { showMapStatus('Your location is outside the Calgary map.'); return; }
    showMapStatus('');
    if (view === 'route') {
      resetRoute();
      setEndpoint(picking ?? 'from', pin(point, 'Current location'));
      mapView?.mark(point);
      clearPick();
    } else {
      switchView('explore');
      selectPlace(pin(point, 'Current location'));
    }
  }, () => showMapStatus('Could not read your location. Check browser permissions.'), { timeout: 7000 });
});
window.addEventListener('keydown', (event) => {
  if (mapMenu.open || about.open) return;
  if (event.key === 'Escape' && !byId('map-layer-options').matches(':popover-open')) {
    const detail = document.activeElement?.closest('.place-detail');
    if (picking) clearPick();
    else if (detail) detail.querySelector<HTMLButtonElement>('.close-detail')?.click();
    else if (document.activeElement === searchInput || resultsPanel.contains(document.activeElement)) {
      setPanelOpen(false);
      const toggle = byId('panel-toggle');
      const fallback = sidebar.hidden ? menuButton : byId('tab-explore');
      (toggle.getClientRects().length ? toggle : fallback).focus();
    }
  }
  if (event.key !== '/' || (event.target instanceof HTMLElement && event.target.matches('input, textarea, [contenteditable]'))) return;
  event.preventDefault();
  switchView('explore');
  searchInput.focus();
});

async function startMap() {
  showMapStatus('Loading the Calgary map…');
  const container = byId('map');
  try {
    const { createMap } = await import('./map-view');
    mapView = createMap(theme, clickMap);
    container.dataset.renderer = 'webgl';
  } catch (error) {
    console.warn('Wayline is switching to the 2D map.', error);
    showMapStatus('Loading the 2D map…');
    try {
      const { createCanvasMap } = await import('./canvas-map');
      const initialTheme = theme;
      mapView = await createCanvasMap(initialTheme, clickMap);
      if (theme !== initialTheme) mapView.setTheme(theme);
      container.dataset.renderer = 'canvas';
    } catch (fallbackError) {
      console.error('Wayline could not start the 2D map.', fallbackError);
      showMapStatus('The map could not load. Reload the page or check that the map data is available.');
      return;
    }
  }
  const scale = container.querySelector('.maplibregl-ctrl-scale, .leaflet-control-scale');
  if (scale) byId('map-scale').append(scale);
  setupLiveTransit(mapView);
  mapView.onMoveEnd(showSearchArea);
  syncResultPins();
  if (activeJourney) mapView.setRoute(activeJourney);
  else if (selected) mapView.mark(selected.point, true, selected.id.startsWith('pin:') ? undefined : selected);
  mapView.whenReady(() => {
    window.addEventListener('hashchange', () => { void openSharedPlace(); });
    if (!selected && view === 'explore') void openSharedPlace();
  });
}
showTheme();
setPanelOpen(true);
if ('ResizeObserver' in window) {
  new ResizeObserver(() => byId('app').style.setProperty('--panel-height', resultsPanel.offsetHeight + 'px')).observe(resultsPanel);
}
setupOffline();
void startMap();
