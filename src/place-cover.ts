// The top of a place page: its cover photo, or a placeholder sign for a business with none, and its description,
// a first-sentence preview with Read more. place-description.ts says where the text comes from.
import { ownDescription } from './place-description';
import { descriptionPreview } from './place-rows';
import { setPlacePhoto } from './place-photos';
import { isBusiness } from './places';
import type { Place, PlaceOverview, PlacePhoto } from './places';
import { poiIcon } from './poi-symbols';
import { action, element, externalLink, icon, websiteUrl } from './ui';

export type PlaceCoverHost = {
  /** Opens the photo viewer on a place's photos, returning focus to the button that opened it. */
  openPhotos: (place: Place, photos: PlacePhoto[], from: HTMLButtonElement) => void;
};

export function createPlaceCover(host: PlaceCoverHost) {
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
    preview.addEventListener('click', () => host.openPhotos(place, photos, preview));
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

  function renderPlaceDescription(preview: HTMLElement, full: HTMLElement, place: Place, overview: PlaceOverview | undefined, readMore: () => void) {
    let description = ownDescription(place);
    let credit: HTMLElement | undefined;
    if (!description) {
      if (!overview) return;
      const url = websiteUrl(overview.url);
      // Wikipedia and Wikivoyage in any language, such as fr.wikipedia.org; Wikidata has one address.
      const hosts = { Wikidata: /^www\.wikidata\.org$/, Wikipedia: /^[a-z]{2,3}\.wikipedia\.org$/, Wikivoyage: /^[a-z]{2,3}\.wikivoyage\.org$/ };
      if (url?.protocol !== 'https:' || !hosts[overview.project]?.test(url.hostname) || !url.pathname.startsWith('/wiki/')) return;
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

  return { renderPlaceCover, renderPlaceDescription };
}
