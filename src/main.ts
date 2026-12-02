import './style.css';
import {
  Accessibility, ArrowUpDown, Bookmark, Bike, BusFront, CarFront, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Coffee, Compass, Copy, Download,
  ExternalLink, Footprints, Globe, Info, Layers, LocateFixed, MapPin, Maximize2, Menu, Minus, Moon, PanelLeftOpen, Phone, Plus, Radar,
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
  placeDetails, placeOverview, placePhotos, placeReference, samePlace, searchPlaces,
} from './places';
import type { Category, Place, PlacePhoto, Point } from './places';
import { poiIcon, poiStyle } from './poi-symbols';
import { originalReviewUrl, placeReviews, reviewLicenses, reviewPlaceUrl } from './reviews';
import { placeHours } from './place-hours';

const icons = {
  Accessibility, ArrowUpDown, Bookmark, Bike, BusFront, CarFront, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Coffee, Compass, Copy, Download,
  ExternalLink, Footprints, Globe, Info, Layers, LocateFixed, MapPin, Maximize2, Menu, Minus, Moon, PanelLeftOpen, Phone, Plus, Radar,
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
const browseType = byId<HTMLSelectElement>('browse-type');
const refreshBrowse = byId<HTMLInputElement>('refresh-browse');
const mapMenu = byId<HTMLDialogElement>('map-menu');
const menuButton = byId('menu-button');
const about = byId<HTMLDialogElement>('about');
const photoViewer = byId<HTMLDialogElement>('photo-viewer');
const photoThumbnails = byId('photo-viewer-thumbnails');
const searchDock = byId('search-form').parentElement!;
let photoGallery: { name: string; photos: PlacePhoto[]; index: number } | undefined;
const sidebar = byId('map-sidebar');
const sidebarSwitch = byId<HTMLInputElement>('show-sidebar');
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
let categoryViewport: ReturnType<MapView['browseViewport']> | undefined;
let categoryPlaces: Place[] = [];
let categoryOrigin: Point | undefined;
let framingCategory = false;
let explorePins: Place[] = [];
let mapView: MapView | undefined;
let activeJourney: Journey | undefined;
let detailReturnFocus: HTMLElement | undefined;

function clearPick() {
  picking = undefined;
  document.documentElement.classList.remove('picking');
  for (const button of document.querySelectorAll('[data-endpoint]')) button.setAttribute('aria-pressed', 'false');
}
function setPanelOpen(open: boolean) {
  resultsPanel.hidden = !open;
  byId('app').dataset.panelOpen = String(open);
  const toggle = byId('panel-toggle');
  const label = open ? 'Close panel' : 'Show panel';
  toggle.title = label;
  toggle.setAttribute('aria-label', label);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.replaceChildren(icon(open ? 'x' : 'panel-left-open'));
  const directions = byId('tab-route');
  directions.classList.toggle('active', open && view === 'route');
  directions.setAttribute('aria-pressed', String(open && view === 'route'));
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
  searchInput.placeholder = next === 'explore' && activeCategory ? categories[activeCategory].title : 'Search Wayline';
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

function addAddressRow(list: HTMLElement, address: string, notice: HTMLElement) {
  const copy = element('button', 'detail-address');
  copy.type = 'button';
  copy.title = 'Copy address';
  copy.setAttribute('aria-label', 'Copy address: ' + address);
  const copyIcon = element('span');
  copyIcon.append(icon('copy'));
  copy.append(element('span', '', address), copyIcon);
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(address);
      notice.textContent = 'Address copied';
      copyIcon.replaceChildren(icon('check'));
      copy.title = 'Address copied';
      drawIcons();
    } catch {
      window.prompt('Copy address', address);
    }
  });
  addDetailRow(list, 'map-pin', copy);
}

function addHoursRow(list: HTMLElement, value: string) {
  if (value.trim() === '24/7') {
    addDetailRow(list, 'clock', element('span', 'hours-open', 'Open 24 hours'));
    return;
  }

  const hours = element('details', 'detail-hours');
  const summary = element('summary');
  const current = placeHours(value);
  if (current) {
    const status = element('span', current.open ? 'hours-open' : 'hours-closed', current.open ? 'Open' : 'Closed');
    const label = element('span');
    label.append(status);
    if (current.transition) label.append(' · ' + current.transition);
    summary.append(label);
    const schedule = element('dl', 'detail-schedule');
    for (const day of current.schedule) {
      const row = element('div', day.current ? 'current-day' : '');
      row.append(element('dt', '', day.day), element('dd', '', day.hours));
      schedule.append(row);
    }
    hours.append(summary, schedule);
  } else {
    summary.append(element('span', '', 'Opening hours'));
    const schedule = value.includes('"') ? value : value.replace(/;\s*/g, '\n');
    hours.append(summary, element('p', '', schedule));
  }
  summary.append(icon('chevron-down'));
  addDetailRow(list, 'clock', hours);
}

function addPhoneRows(list: HTMLElement, value: string) {
  for (const entry of value.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const phone = entry.trim();
    if (!phone) continue;
    const match = /^([+\d\s().-]+?)(?:\s*(?:x|ext\.?)\s*(\d+))?(?:\s*"([^"]+)")?$/i.exec(phone);
    if (!match) {
      addDetailRow(list, 'phone', phone);
      continue;
    }
    const [, number, extension, description] = match;
    const dial = number.replace(/[^\d+]/g, '');
    const local = /^(?:\+?1)?(\d{3})(\d{3})(\d{4})$/.exec(dial);
    const label = local ? `(${local[1]}) ${local[2]}-${local[3]}` : number.trim();
    const suffix = (extension ? ' ext. ' + extension : '') + (description ? ' (' + description + ')' : '');
    const href = /^\+?\d+$/.test(dial) ? 'tel:' + dial + (extension ? ';ext=' + extension : '') : undefined;
    addDetailRow(list, 'phone', label + suffix, href);
  }
}

function photoDateLabel(value?: string) {
  if (!value || !/^\d{4}(?:-\d{2}){0,2}$/.test(value)) return '';
  const date = new Date(value);
  if (!Number.isFinite(+date)) return '';
  return 'Taken ' + date.toLocaleDateString(undefined, {
    year: 'numeric', month: value.length > 4 ? 'short' : undefined,
    day: value.length > 7 ? 'numeric' : undefined, timeZone: 'UTC',
  });
}

function showGalleryPhoto(index: number) {
  if (!photoGallery) return;
  const { name, photos } = photoGallery;
  photoGallery.index = (index + photos.length) % photos.length;
  const current = photoGallery.index;
  const photo = photos[current];
  const image = element('img');
  image.alt = name;
  image.decoding = 'async';
  image.src = photoAsset(photo.file);
  byId('photo-viewer-stage').replaceChildren(image);
  const license = websiteUrl(photo.licenseUrl);
  const attribution = [
    photo.author,
    license?.origin === 'https://creativecommons.org' ? externalLink(photo.license, license.href) : photo.license,
    externalLink('Wikimedia Commons', photo.source),
  ].filter(Boolean);
  byId('photo-viewer-credit').replaceChildren(...attribution.flatMap((part, position) => position ? [' · ', part] : [part]));
  const date = byId('photo-viewer-date');
  date.textContent = photoDateLabel(photo.taken);
  date.hidden = !date.textContent;
  byId('photo-position').textContent = (current + 1) + ' of ' + photos.length;
  photoThumbnails.querySelector('[aria-current]')?.removeAttribute('aria-current');
  const selected = photoThumbnails.children[current];
  selected.setAttribute('aria-current', 'true');
  if (photoViewer.open) selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function openPhotoGallery(name: string, photos: PlacePhoto[], trigger: HTMLButtonElement) {
  photoGallery = { name, photos, index: 0 };
  byId('photo-viewer-title').textContent = name;
  byId('photo-viewer-controls').hidden = photos.length < 2;
  photoThumbnails.replaceChildren(...photos.map((photo, index) => {
    const button = element('button');
    button.type = 'button';
    button.setAttribute('aria-label', 'Show photo ' + (index + 1) + ' of ' + photos.length);
    button.addEventListener('click', () => showGalleryPhoto(index));
    const thumbnail = element('img');
    thumbnail.alt = '';
    thumbnail.src = photoAsset(photo.file);
    button.append(thumbnail);
    return button;
  }));
  showGalleryPhoto(0);
  trigger.focus({ preventScroll: true });
  byId('photo-viewer-search').append(searchDock);
  photoViewer.showModal();
}

async function renderPlacePhoto(heading: HTMLElement, place: Place) {
  const photos = (await placePhotos(place)).filter((photo) => /^[a-f0-9]{20}\.(jpg|png|webp|gif)$/.test(photo.file)
    && websiteUrl(photo.source)?.origin === 'https://commons.wikimedia.org');
  if (!photos.length || !heading.isConnected) return;
  const preview = action('', 'maximize-2', () => openPhotoGallery(place.name, photos, preview), 'detail-photo');
  preview.setAttribute('aria-label', 'Open photo of ' + place.name);
  preview.setAttribute('aria-haspopup', 'dialog');
  preview.setAttribute('aria-controls', 'photo-viewer');
  const image = element('img');
  image.alt = place.name;
  image.decoding = 'async';
  preview.prepend(image);
  image.addEventListener('load', () => {
    if (!heading.isConnected) return;
    if (image.naturalHeight > image.naturalWidth) preview.classList.add('detail-photo-portrait');
    heading.before(preview);
    drawIcons();
  }, { once: true });
  image.src = photoAsset(photos[0].file);
}

function externalLink(label: string, href: string) {
  const link = element('a', '', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

async function renderPlaceOverview(container: HTMLElement, place: Place) {
  const description = place.description?.trim();
  if (description) {
    container.append(element('p', '', description));
  } else {
    const overview = await placeOverview(place);
    if (!overview || !container.isConnected) return;
    const url = websiteUrl(overview.url);
    const hosts = { Wikidata: 'www.wikidata.org', Wikipedia: 'en.wikipedia.org', Wikivoyage: 'en.wikivoyage.org' };
    if (url?.protocol !== 'https:' || url.hostname !== hosts[overview.project] || !url.pathname.startsWith('/wiki/')) return;
    const structuredData = overview.project === 'Wikidata';
    const license = structuredData
      ? externalLink('CC0', 'https://creativecommons.org/publicdomain/zero/1.0/')
      : externalLink('CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0/');
    const credit = element('p', 'detail-description-credit');
    credit.append(structuredData ? 'From ' : 'Excerpt from ', externalLink(overview.project, url.href), ' · ', license);
    container.append(element('p', '', overview.text), credit);
  }
  container.hidden = false;
}

async function renderPlaceReviews(section: HTMLElement, place: Place) {
  const url = reviewPlaceUrl(place);
  if (!url) return;
  const heading = element('div', 'detail-reviews-heading');
  heading.append(element('h3', '', 'Reviews'), externalLink('Add a review on Mangrove', url));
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
      credit.append(externalLink('Original on Mangrove', originalReviewUrl(review.signature)), ' · ', externalLink(license.name, license.url));
      item.append(credit);
      list.append(item);
    }
    content.append(list);
  } catch {
    content.append(element('p', 'muted', 'Local reviews are unavailable.'));
  }
}

function renderDetail(place: Place) {
  const detail = byId(view === 'saved' ? 'saved-detail' : 'place-detail');
  const title = element('h2', '', place.name);
  title.id = detail.id + '-title';
  title.tabIndex = -1;
  detail.setAttribute('role', 'region');
  detail.setAttribute('aria-labelledby', title.id);
  const heading = element('div', 'detail-heading');
  const kind = element('p', 'detail-kind');
  kind.append(poiIcon(place.kind), kindLabel(place));
  if (place.network) kind.append(' · ' + place.network);
  heading.append(title, kind);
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
  const directions = action('Directions', 'route', () => directionsTo(place), 'emphasis');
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
      void runExplore(false, place, true);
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
  if (place.address) addAddressRow(info, place.address, notice);
  else addDetailRow(info, 'map-pin', formatPoint(place.point));
  if (place.openingHours) addHoursRow(info, place.openingHours);
  const website = websiteUrl(place.website);
  if (website) addDetailRow(info, 'globe', website.hostname.replace(/^www\./, ''), website.href);
  if (place.phone) addPhoneRows(info, place.phone);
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
  const overview = element('div', 'detail-description');
  overview.hidden = true;
  detail.replaceChildren(heading, actions, choices, overview, info, notice);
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
  void renderPlaceOverview(overview, place);
  void renderPlacePhoto(heading, place);
  void renderPlaceReviews(reviews, place);
  return detail;
}
function selectPlace(place: Place, fly = true) {
  shareRequest++;
  selected = place;
  setPanelOpen(true);
  const active = document.activeElement;
  if (!active?.closest('.place-detail')) {
    detailReturnFocus = active instanceof HTMLElement && active.matches('button, input') ? active : undefined;
  }
  const detail = renderDetail(place);
  resultsPanel.scrollTop = 0;
  detail.querySelector('h2')?.focus({ preventScroll: true });
  const selectedView = view;
  void placeDetails(place).then((record) => {
    if (record !== place && selected === place && view === selectedView && !detail.hidden) {
      const restoreFocus = detail.contains(document.activeElement);
      selected = record;
      renderDetail(record);
      if (restoreFocus) detail.querySelector('h2')?.focus({ preventScroll: true });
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
function directionsTo(place: Place) {
  resetRoute();
  setEndpoint('to', place);
  switchView('route');
  routeInputs.from.focus();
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
  categoryViewport = undefined;
  categoryPlaces = [];
  categoryOrigin = undefined;
  byId('app').toggleAttribute('data-browsing-category', Boolean(active));
  byId('browse-controls').hidden = !active;
  byId('browse-filters').hidden = true;
  browseType.value = '';
  searchInput.placeholder = active ? categories[active].title : 'Search Wayline';
  searchArea.hidden = true;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-category]')) {
    button.setAttribute('aria-pressed', String(button.dataset.category === active));
  }
}

function renderBrowseRows(places: Place[]) {
  const list = byId('place-list');
  list.replaceChildren(...places.map((place) => {
    const card = element('li', 'browse-card');
    const button = element('button', 'browse-place');
    button.type = 'button';
    button.addEventListener('click', () => selectPlace(place));
    const summary = element('span', 'browse-summary');
    const metadata = element('span', 'browse-meta', kindLabel(place));
    const nearby = categoryOrigin ? distance(111_195 * Math.hypot(
      (place.point[0] - categoryOrigin[0]) * Math.cos(categoryOrigin[1] * Math.PI / 180), place.point[1] - categoryOrigin[1],
    )) : '';
    if (nearby) metadata.textContent += ` · ${nearby}`;
    const rating = element('span', 'browse-rating');
    rating.hidden = true;
    const description = element('span', 'browse-description');
    description.hidden = true;
    summary.append(element('strong', '', place.name), rating, metadata, description);
    const visual = element('span', 'browse-visual');
    visual.style.setProperty('--browse-color', poiStyle(place.kind).color);
    visual.setAttribute('aria-hidden', 'true');
    visual.append(poiIcon(place.kind));
    button.append(summary, visual);
    const actions = element('div', 'browse-actions');
    actions.append(action('Directions', 'route', () => directionsTo(place)));
    card.append(button, actions);
    void placeDetails(place).then((record) => {
      if (record.address) metadata.textContent += ` · ${record.address}`;
      if (record.description) {
        description.textContent = record.description;
        description.hidden = false;
      }
      const url = websiteUrl(record.website);
      if (url) actions.append(externalLink('Website', url.href));
    }).catch(() => {});
    void placePhotos(place).then((photos) => {
      const photo = photos.find(({ file, source }) => /^[a-f0-9]{20}\.(jpg|png|webp|gif)$/.test(file)
        && websiteUrl(source)?.origin === 'https://commons.wikimedia.org');
      if (!photo || !card.isConnected) return;
      const img = element('img');
      img.alt = '';
      img.decoding = 'async';
      img.loading = 'lazy';
      img.addEventListener('load', () => {
        visual.replaceChildren(img);
        const credit = externalLink('Photo credit', photo.source);
        credit.title = `${photo.author} · ${photo.license}`;
        credit.className = 'browse-credit';
        actions.append(credit);
      }, { once: true });
      visual.append(img);
      img.src = photoAsset(photo.file);
    }).catch(() => {});
    void placeReviews(place).then((reviews) => {
      const scores = reviews.flatMap(({ rating }) => typeof rating === 'number' ? [rating] : []);
      if (!scores.length) return;
      const score = scores.reduce((total, value) => total + value, 0) / scores.length / 20;
      rating.textContent = `${score.toFixed(1)} / 5 · ${scores.length} ${scores.length === 1 ? 'review' : 'reviews'}`;
      rating.hidden = false;
    }).catch(() => {});
    return card;
  }));
  drawIcons();
}

function displayBrowseResults() {
  const places = browseType.value ? categoryPlaces.filter((place) => place.kind === browseType.value) : categoryPlaces;
  byId('browse-count').textContent = `${places.length} ${places.length === 1 ? 'place' : 'places'}`;
  explorePins = places;
  renderBrowseRows(places);
  if (view === 'explore') syncResultPins();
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
  if (view !== 'explore' || resultsPanel.hidden || !byId('place-detail').hidden || !activeCategory || !categoryViewport || !mapView || framingCategory) return;
  const { center, zoom } = mapView.browseViewport();
  const [lon, lat] = categoryViewport.center;
  const moved = Math.hypot((center[0] - lon) * Math.cos(lat * Math.PI / 180), center[1] - lat) >= 0.0025
    || Math.abs(zoom - categoryViewport.zoom) >= 0.25;
  searchArea.hidden = !moved || refreshBrowse.checked;
  if (moved && refreshBrowse.checked) void runExplore();
}
async function runExplore(submit = false, around?: Place, frame = false) {
  currentSearch?.abort();
  const controller = new AbortController();
  currentSearch = controller;
  const query = searchInput.value.trim();
  exploreStatus.textContent = submit && query ? 'Searching…' : '';
  try {
    if (activeCategory) {
      const requestedViewport = mapView?.browseViewport();
      const center = around?.point ?? (frame ? biasPoint() : requestedViewport?.center ?? biasPoint());
      const result = await nearbyPlaces(activeCategory, center, frame);
      if (controller.signal.aborted || !activeCategory) return;
      const category = categories[activeCategory];
      const title = byId('place-heading');
      if (frame || title.hidden) title.textContent = around ? category.title + ' near ' + around.name : category.title + ' nearby';
      title.hidden = false;
      categoryPlaces = result;
      categoryOrigin = center;
      const types = new Map(result.map((place) => [place.kind, kindLabel(place)]));
      const previous = browseType.value;
      browseType.replaceChildren(new Option('All types', ''), ...[...types].map(([kind, label]) => new Option(label, kind)));
      browseType.value = types.has(previous) ? previous : '';
      byId('browse-filters').hidden = result.length === 0;
      displayBrowseResults();
      if (frame && view === 'explore' && !resultsPanel.hidden && byId('place-detail').hidden && mapView && result.length) {
        framingCategory = true;
        try { mapView.fitPlaces(result.filter((place) => supportedPoint(place.point))); }
        finally { framingCategory = false; }
      }
      categoryViewport = frame ? mapView?.browseViewport() : requestedViewport;
      searchArea.hidden = true;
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
    const center = biasPoint();
    const [local, remote] = await Promise.all([
      searchPlaces(query, center).catch(() => []),
      submit ? geocode(query, center, controller.signal).catch(() => []) : [],
    ]);
    if (controller.signal.aborted) return;
    const result = remote.length ? await Promise.all(remote.map((place) => placeDetails(place, false))) : local;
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
const clock = new Intl.DateTimeFormat('en-CA', { hour: 'numeric', minute: '2-digit', timeZone: region.timeZone });
const time = (value: string) => clock.format(new Date(value));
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

function openView(next: View) {
  if (mapMenu.open) mapMenu.close();
  switchView(next);
  if (next === 'route') {
    routeInputs.from.focus();
    return;
  }
  byId(next === 'explore' ? 'place-detail' : 'saved-detail').hidden = true;
  (next === 'explore' ? searchInput : byId('saved-heading')).focus();
}
byId('tab-route').addEventListener('click', () => openView('route'));
function closeSearchPanel() {
  if (view === 'explore') {
    currentSearch?.abort();
    clearTimeout(searchTimer);
    updateCategories();
    searchInput.value = '';
    byId('place-detail').hidden = true;
    exploreStatus.textContent = '';
    displayPlaces('', []);
  }
  setPanelOpen(false);
}
function closePlaceDetail() {
  if (view === 'route') return false;
  const detail = byId(view === 'saved' ? 'saved-detail' : 'place-detail');
  if (detail.hidden) return false;
  detail.hidden = true;
  if (view === 'explore' && byId('place-heading').hidden && !exploreStatus.textContent) closeSearchPanel();
  const focus = detailReturnFocus?.isConnected && detailReturnFocus.getClientRects().length ? detailReturnFocus : searchInput;
  detailReturnFocus = undefined;
  focus.focus({ preventScroll: true });
  return true;
}
byId('panel-toggle').addEventListener('click', () => {
  if (resultsPanel.hidden) setPanelOpen(true);
  else if (!closePlaceDetail()) {
    closeSearchPanel();
    if (view === 'explore') searchInput.focus({ preventScroll: true });
  }
});
menuButton.addEventListener('click', () => {
  mapMenu.showModal();
  menuButton.setAttribute('aria-expanded', 'true');
});
mapMenu.addEventListener('close', () => menuButton.setAttribute('aria-expanded', String(mapMenu.open)));
sidebarSwitch.checked = readLocal<boolean>('show-sidebar', true) !== false;
sidebar.hidden = !sidebarSwitch.checked;
sidebarSwitch.addEventListener('change', () => {
  sidebar.hidden = !sidebarSwitch.checked;
  storeLocal('show-sidebar', sidebarSwitch.checked);
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-view-link]')) {
  button.addEventListener('click', () => openView(button.dataset.viewLink as View));
}
function openAbout() {
  if (mapMenu.open) mapMenu.close();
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
}
for (const button of document.querySelectorAll('[data-about]')) button.addEventListener('click', openAbout);
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-category]')) {
  button.addEventListener('click', () => {
    switchView('explore');
    const category = button.dataset.category as Category;
    updateCategories(activeCategory === category ? undefined : category);
    byId('place-detail').hidden = true;
    searchInput.value = '';
    void runExplore(false, undefined, Boolean(activeCategory));
  });
}
searchArea.addEventListener('click', () => { searchArea.hidden = true; void runExplore(); });
browseType.addEventListener('change', displayBrowseResults);
refreshBrowse.addEventListener('change', showSearchArea);
photoViewer.addEventListener('close', () => {
  if (!photoViewer.open && photoViewer.contains(searchDock)) byId('app').prepend(searchDock);
});
function moveGalleryPhoto(step: number) {
  if (photoGallery && photoGallery.photos.length > 1) showGalleryPhoto(photoGallery.index + step);
}
byId('photo-previous').addEventListener('click', () => moveGalleryPhoto(-1));
byId('photo-next').addEventListener('click', () => moveGalleryPhoto(1));
photoViewer.addEventListener('keydown', (event) => {
  if (event.target === searchInput || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
  event.preventDefault();
  moveGalleryPhoto(event.key === 'ArrowLeft' ? -1 : 1);
});
function returnToMapSearch() {
  if (!photoViewer.open) return;
  photoViewer.close();
  byId('app').prepend(searchDock);
  searchInput.focus({ preventScroll: true });
}
searchInput.addEventListener('input', () => {
  returnToMapSearch();
  if (view !== 'explore' || resultsPanel.hidden) switchView('explore');
  updateCategories();
  byId('place-detail').hidden = true;
  currentSearch?.abort();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { void runExplore(); }, 90);
});
byId('search-clear').addEventListener('click', () => {
  searchInput.value = '';
  searchInput.dispatchEvent(new Event('input', { bubbles: true }));
  searchInput.focus({ preventScroll: true });
});
searchInput.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowDown' || view !== 'explore') return;
  const first = byId('place-list').querySelector('button');
  if (!first) return;
  event.preventDefault();
  returnToMapSearch();
  byId('place-detail').hidden = true;
  setPanelOpen(true);
  first.focus();
});
byId('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  returnToMapSearch();
  if (view !== 'explore' || resultsPanel.hidden) switchView('explore');
  clearTimeout(searchTimer);
  if (activeCategory && !searchInput.value.trim()) {
    byId('place-detail').hidden = true;
    void runExplore(false, undefined, true);
    return;
  }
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
  if (mapMenu.open || about.open || photoViewer.open) return;
  if (event.key === 'Escape' && !byId('map-layer-options').matches(':popover-open')) {
    if (picking) clearPick();
    else if (!resultsPanel.hidden && (searchDock.contains(document.activeElement) || resultsPanel.contains(document.activeElement))) {
      event.preventDefault();
      if (!closePlaceDetail()) {
        closeSearchPanel();
        const toggle = byId('panel-toggle');
        (toggle.getClientRects().length ? toggle : searchInput).focus();
      }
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
    if (view === 'explore' && activeCategory && !categoryViewport) void runExplore(false, undefined, true);
  });
}
showTheme();
setPanelOpen(true);
if ('ResizeObserver' in window) {
  new ResizeObserver(() => byId('app').style.setProperty('--panel-height', resultsPanel.offsetHeight + 'px')).observe(resultsPanel);
}
setupOffline();
void startMap();
