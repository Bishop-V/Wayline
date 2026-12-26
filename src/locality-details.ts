import { isNeighbourhood, loadAreas } from './areas';
import { deviceTimeZone, resolveTimeZoneAt } from './region-time';
import { withScrollArrows } from './scroll-arrows';
import { setPlacePhoto } from './place-photos';
import { browseCandidates, kindLabel, nearbyAreaAt, nearbyPlaces, placeDetails, rankBrowsePlaces } from './places';
import { coverPhotos } from './commons-live';
import { creditButton } from './credit-button';
import type { Place } from './places';
import { poiIcon } from './poi-symbols';
import { element, externalLink, icon } from './ui';
import { areaForecast, weatherCell, weatherCreditLabel } from './weather';

const localityBrowseRadius = 15_000;

export function renderLocalityWeather(heading: HTMLElement, place: Place, timeIn: (value: string, zone: string) => string) {
  const weather = element('div', 'locality-weather');
  weather.hidden = true;
  heading.append(weather);
  void Promise.all([
    areaForecast(weatherCell(place.point)),
    resolveTimeZoneAt(place.point),
  ]).then(([{ icon: glyph, label, temperature }, resolvedZone]) => {
    if (!weather.isConnected) return;
    const credit = element('p');
    credit.append('Forecast from ', externalLink('MET Norway', 'https://www.met.no/en'), ' · ', externalLink('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'));
    const stamp = element('time');
    stamp.dateTime = new Date().toISOString();
    // The town's own clock, not the one directions use. The zone is kept for when the 12-hour setting changes.
    const zone = resolvedZone ?? deviceTimeZone();
    stamp.dataset.localityTime = zone;
    stamp.textContent = timeIn(stamp.dateTime, zone);
    const conditions = element('span');
    conditions.append(icon(glyph), label + ' · ' + temperature + '°C');
    weather.append(conditions, stamp, creditButton(credit, weatherCreditLabel), credit);
    weather.hidden = false;
  }).catch(() => {});
}

export function renderLocalityRecommendations(
  panel: HTMLElement, place: Place, openPlace: (place: Place) => void, browseHotels: (radius: number) => void,
) {
  const area = nearbyAreaAt(place.point, localityBrowseRadius);
  const sections = [
    { label: 'Hotels', places: nearbyPlaces({ category: 'hotels' }, place.point, { area }).then((matches) => matches.slice(0, 6)),
      more: () => browseHotels(localityBrowseRadius) },
    { label: 'Vacation rentals', places: Promise.all(['apartment', 'chalet', 'holiday_home'].map((kind) =>
      browseCandidates({ kind }, place.point, { area }))).then((groups) => rankBrowsePlaces({}, place.point, groups.flat(), {}, 6)) },
    { label: 'Nearby neighbourhoods', places: loadAreas().then((areas) => rankBrowsePlaces({}, place.point,
      areas.map(({ properties }) => properties.place).filter((item) => isNeighbourhood(item) && area.contains(item.point)), {}, 6)) },
  ];
  for (const { label, places, more } of sections) {
    const section = element('section', 'locality-recommendations');
    section.hidden = true;
    panel.append(section);
    void places.then((places) => {
      if (!section.isConnected || places.length === 0) return;
      const list = element('div', 'locality-card-list');
      list.setAttribute('role', 'group');
      list.setAttribute('aria-label', label);
      section.append(element('h3', '', label), withScrollArrows(list, label.toLowerCase()));
      for (const item of places) {
        const button = element('button', 'locality-card');
        button.type = 'button';
        button.addEventListener('click', () => openPlace(item));
        const imageBox = element('span', 'locality-card-image');
        imageBox.append(poiIcon(item));
        button.append(imageBox, element('strong', '', item.name), element('small', '', kindLabel(item)));
        list.append(button);
        void placeDetails(item, false).then(coverPhotos).then(([photo]) => {
          if (!photo || !imageBox.isConnected) return;
          const image = element('img');
          image.alt = '';
          image.loading = 'lazy';
          image.decoding = 'async';
          image.addEventListener('load', () => {
            image.dataset.loaded = '';
            imageBox.replaceChildren(image);
          }, { once: true });
          imageBox.append(image);
          setPlacePhoto(image, photo);
        }).catch(() => {});
      }
      if (more) {
        const browse = element('button', 'text-button locality-more', 'View more hotels');
        browse.type = 'button';
        browse.addEventListener('click', more);
        section.append(browse);
      }
      section.hidden = false;
    }).catch(() => {});
  }
}
