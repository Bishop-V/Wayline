// Builds a place page inside its container: heading, tabs, action buttons, contact and About rows,
// media, departure board, description, reviews, and links back to OpenStreetMap.
import { isPopulatedPlace } from './areas';
import { renderPlaceContribution } from './contribute';
import { hasDepartures, stationDepartures } from './departure-board';
import { renderLocalityRecommendations, renderLocalityWeather } from './locality-details';
import { renderPlaceMedia } from './place-media';
import { localitySubtitle, renderGoodToKnow, wheelchairLabels } from './place-presentation';
import { addDetailRow } from './place-rows';
import type { createPlaceCover } from './place-cover';
import type { createPlaceRows } from './place-rows';
import type { createPlaceTabs } from './place-tabs';
import { kindLabel, osmFeature, samePlace } from './places';
import type { BrowseQuery, Place, PlaceOverview, PlacePhoto } from './places';
import { poiIcon } from './poi-symbols';
import { formatPoint } from './share';
import type { RenderTime } from './trip-clock';
import { action, element, icon, iconAction, websiteUrl } from './ui';

type PlaceRows = Pick<
  ReturnType<typeof createPlaceRows>,
  'addCopyDetailRow' | 'addWebsiteRow' | 'addPhoneRows' | 'addHoursRow' | 'syncClosedBanner'
>;
type PlaceCover = ReturnType<typeof createPlaceCover>;
type PlaceTabs = ReturnType<typeof createPlaceTabs>;
type StationDepartures = ReturnType<typeof stationDepartures>;

export type PlaceDetailHost = {
  rows: PlaceRows;
  cover: PlaceCover;
  tabs: PlaceTabs;
  routeTime: RenderTime;
  timeIn: (value: string, zone: string) => string;
  beginLoading: () => () => void;
  openTrip: (departure: { route: string; headsign?: string; trip: string }) => void;
  close: () => void;
  directionsTo: (place: Place) => void;
  saveButton: (place: Place, notice: HTMLElement) => HTMLButtonElement;
  nearbyControlsId: string;
  openNearby: (place: Place, trigger: HTMLButtonElement) => void;
  bindNearbyTrigger: (place: Place, trigger: HTMLButtonElement) => boolean;
  share: (place: Place, trigger: HTMLButtonElement) => void;
  openGallery: (place: Place, photos: PlacePhoto[], trigger: HTMLButtonElement, index: number) => void;
  selectPlace: (place: Place) => void;
  searchNearPlace: (place: Place, query: BrowseQuery, radius?: number) => void;
  renderReviews: (panel: HTMLElement, place: Place) => Promise<void> | void;
  areaOrigin: () => Place | undefined;
};

function buildOsmLinks(place: Place) {
  const osm = element('a', 'osm-link', 'View or edit in OpenStreetMap');
  const openMap = new URL('https://www.openstreetmap.org/');
  const feature = osmFeature(place);
  if (feature) openMap.pathname = '/' + feature;
  else openMap.hash = 'map=17/' + place.point[1] + '/' + place.point[0];
  osm.href = openMap.href;
  osm.target = '_blank';
  osm.rel = 'noopener noreferrer';
  osm.append(icon('external-link'));

  const issues = element('a', 'osm-link', 'Report a map issue');
  const note = new URL('/note/new', openMap);
  note.hash = 'map=17/' + place.point[1] + '/' + place.point[0];
  issues.href = note.href;
  issues.target = '_blank';
  issues.rel = 'noopener noreferrer';

  const links = element('div', 'osm-links');
  links.append(osm, issues);
  return links;
}

function buildContactInfo(place: Place, locality: boolean, rows: PlaceRows) {
  const contactInfo = element('ul', 'detail-info');
  if (!locality && place.address) rows.addCopyDetailRow(contactInfo, 'map-pin', 'Address', place.address);
  if (place.openingHours) rows.addHoursRow(contactInfo, place.openingHours, place);
  const website = websiteUrl(place.website);
  if (website) rows.addWebsiteRow(contactInfo, website);
  if (place.phone) rows.addPhoneRows(contactInfo, place.phone);
  return contactInfo;
}

function buildAboutInfo(
  place: Place,
  rows: PlaceRows,
  kind: HTMLElement,
  aboutPanel: HTMLElement,
  openAbout: () => void,
) {
  const aboutInfo = element('ul', 'detail-info');
  if (place.aliases?.length) addDetailRow(aboutInfo, 'tag', 'Also known as ' + place.aliases.join(', '));
  if (!place.address) rows.addCopyDetailRow(aboutInfo, 'map-pin', 'Coordinates', formatPoint(place.point));
  if (place.operator && place.operator !== place.network) addDetailRow(aboutInfo, 'info', 'Operated by ' + place.operator);
  const access = place.wheelchair;
  if (access === 'yes' || access === 'limited' || access === 'no') {
    const row = addDetailRow(aboutInfo, 'accessibility', wheelchairLabels[access]);
    if (access !== 'no') {
      row.tabIndex = -1;
      const badge = action('', 'accessibility', () => {
        openAbout();
        row.focus();
      }, 'detail-accessibility');
      badge.dataset.tooltip = wheelchairLabels[access];
      badge.setAttribute('aria-label', wheelchairLabels[access]);
      badge.setAttribute('aria-controls', aboutPanel.id);
      kind.append(badge);
    }
  }
  return aboutInfo;
}

function buildHeading(place: Place, detailId: string, locality: boolean, transit: StationDepartures | undefined, host: PlaceDetailHost) {
  const title = element('h2', '', place.name);
  title.id = detailId + '-title';
  title.title = place.name;
  title.tabIndex = -1;
  const heading = element('div', 'detail-heading');
  const kind = element('p', 'detail-kind');
  if (locality) kind.textContent = localitySubtitle(place);
  else kind.append(poiIcon(place), kindLabel(place));
  if (place.network) kind.append(' · ' + place.network);
  heading.append(title);
  if (transit) heading.append(transit.stopCodes);
  heading.append(kind);
  // Closed for now is said under the kind of place too, where it's seen before the details.
  host.rows.syncClosedBanner(kind, place);
  if (locality) renderLocalityWeather(heading, place, host.timeIn);
  return { title, heading, kind };
}

function buildActions(place: Place, notice: HTMLElement, host: PlaceDetailHost) {
  const actions = element('div', 'detail-actions');
  const save = host.saveButton(place, notice);
  const directions = action('Directions', 'corner-up-right', () => host.directionsTo(place), 'emphasis');
  const nearby = action('Nearby', 'nearby', () => host.openNearby(place, nearby));
  const nearbyOpen = host.bindNearbyTrigger(place, nearby);
  nearby.setAttribute('aria-controls', host.nearbyControlsId);
  nearby.setAttribute('aria-expanded', String(nearbyOpen));
  const copy = action('Share', 'share-2', () => { host.share(place, copy); });
  actions.append(directions, save, nearby, copy);
  return actions;
}

export function createPlaceDetail(host: PlaceDetailHost) {
  return function renderDetail(detail: HTMLElement, place: Place, photos: PlacePhoto[], overview: PlaceOverview | undefined) {
    const locality = isPopulatedPlace(place);
    detail.toggleAttribute('data-locality', locality);
    const transit = hasDepartures(place)
      ? stationDepartures(place, host.routeTime, host.beginLoading, host.openTrip)
      : undefined;
    const { title, heading, kind } = buildHeading(place, detail.id, locality, transit, host);
    detail.setAttribute('role', 'region');
    detail.setAttribute('aria-labelledby', title.id);

    const overviewPanel = element('div');
    const reviewsPanel = element('div');
    const aboutPanel = element('div');
    const areaOrigin = host.areaOrigin();
    detail.toggleAttribute('data-area-trail', Boolean(areaOrigin));
    const origin = areaOrigin && !samePlace(areaOrigin, place) ? areaOrigin : undefined;
    const tabs = host.tabs(detail, { overview: overviewPanel, reviews: reviewsPanel, about: aboutPanel }, transit?.panel, origin);

    const navigation = element('div', 'detail-navigation');
    const close = iconAction('x', 'Close details', () => { host.close(); }, 'icon-button detail-close');
    const scrollTitle = element('div', 'detail-scroll-title', place.name);
    scrollTitle.setAttribute('aria-hidden', 'true');
    navigation.append(scrollTitle, tabs.back, close);
    const header = element('header', 'detail-header');
    header.append(navigation, heading, tabs.tabList);

    const notice = element('p', 'muted detail-notice');
    notice.setAttribute('role', 'status');
    const actions = buildActions(place, notice, host);
    const contactInfo = buildContactInfo(place, locality, host.rows);
    const aboutInfo = buildAboutInfo(place, host.rows, kind, aboutPanel, () => tabs.select('about'));

    const preview = element('div', 'detail-description detail-description-preview');
    const full = element('div', 'detail-description detail-description-full');
    full.id = detail.id + '-description';
    preview.hidden = full.hidden = true;
    overviewPanel.append(actions, preview);
    if (contactInfo.childElementCount) overviewPanel.append(contactInfo);
    if (!locality) renderGoodToKnow(overviewPanel, place, detail.id + '-good-to-know');
    renderPlaceMedia(overviewPanel, place, photos, (list, index, trigger) => host.openGallery(place, list, trigger, index));
    aboutPanel.append(full);
    if (aboutInfo.childElementCount) aboutPanel.append(aboutInfo);
    aboutPanel.append(buildOsmLinks(place));

    if (transit) {
      transit.panel.id = detail.id + '-departures';
      transit.button.setAttribute('aria-controls', transit.panel.id);
      transit.button.addEventListener('click', () => {
        tabs.openBoard(transit.button);
        void transit.showBoard();
      });
      overviewPanel.append(transit.summary);
    }

    host.cover.renderPlaceDescription(preview, full, place, overview, () => {
      tabs.select('about');
      tabs.focusTab();
    });
    if (locality) {
      preview.prepend(element('h3', '', 'Quick facts'));
      renderLocalityRecommendations(overviewPanel, place,
        (item) => { host.selectPlace(item); },
        (radius) => host.searchNearPlace(place, { category: 'hotels' }, radius));
    } else renderPlaceContribution(overviewPanel, place);

    host.cover.renderPlaceCover(heading, place, photos);
    detail.replaceChildren(header, notice, overviewPanel, reviewsPanel, aboutPanel);
    if (transit) {
      detail.append(transit.panel);
      void transit.load().catch(() => {});
    }
    void host.renderReviews(reviewsPanel, place);
  };
}
