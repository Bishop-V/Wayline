import { isPopulatedPlace } from './areas';
import type { MapPlaceHover } from './map-renderer';
import { appendWheelchairAccess, localitySubtitle, placeRating } from './place-presentation';
import { coverPhotos } from './commons-live';
import { kindLabel, placeDetails } from './places';
import type { Place } from './places';
import { createPreviewGallery } from './preview-gallery';
import { resolveTimeZoneAt } from './region-time';
import { element, iconAction } from './ui';

type PlacePreviewOptions = {
  shell: HTMLElement;
  searchDock: HTMLElement;
  showDetails: (place: Place, keyboard: boolean) => void;
  directionsTo: (place: Place) => void;
  saveButton: (place: Place, notice: HTMLElement) => HTMLButtonElement;
  openingHoursLabel: (value: string, point: Place['point']) => HTMLElement | undefined;
  /** Starts loading what a click on the place will need, once the pointer has rested on it. */
  prefetch?: (place: Place) => void;
};

async function previewHoursLabel(
  record: Place,
  openingHoursLabel: PlacePreviewOptions['openingHoursLabel'],
) {
  const hours = record.openingHours?.trim();
  if (!hours) return;
  if (hours === '24/7') return element('span', 'hours-open', 'Open 24 hours');
  await resolveTimeZoneAt(record.point);
  return openingHoursLabel(hours, record.point);
}

export function createPlaceHover({ shell, searchDock, showDetails, directionsTo, saveButton, openingHoursLabel, prefetch }: PlacePreviewOptions): MapPlaceHover {
  const preview = element('div', 'map-place-preview');
  preview.hidden = true;
  shell.append(preview);
  let current: HTMLElement | string | undefined;
  let localityUnderPointer: string | undefined;
  let showTimer: number | undefined;
  let dismissTimer: number | undefined;

  function hide() {
    window.clearTimeout(showTimer);
    window.clearTimeout(dismissTimer);
    current = undefined;
    localityUnderPointer = undefined;
    preview.hidden = true;
    preview.replaceChildren();
  }

  function dismissSoon() {
    window.clearTimeout(dismissTimer);
    dismissTimer = window.setTimeout(() => {
      if (!preview.matches(':hover')) hide();
    }, preview.hidden ? 0 : 220);
  }

  function position(rect: DOMRect, ready: boolean) {
    const map = shell.getBoundingClientRect();
    const dock = searchDock.getBoundingClientRect();
    preview.style.maxHeight = '';
    const { offsetWidth: width, offsetHeight: height } = preview;
    const x = (rect.left + rect.right - width) / 2;
    const left = Math.max(map.left + 8, Math.min(map.right - width - 8, x));
    const overlapsSearch = dock.width > 0 && left < dock.right && left + width > dock.left;
    const topLimit = overlapsSearch ? Math.max(map.top + 8, dock.bottom + 4) : map.top + 8;
    const bottomLimit = map.bottom - 8;
    const below = Math.max(topLimit, rect.bottom + 7);
    const above = Math.min(bottomLimit, rect.top - 7);
    const spaceBelow = bottomLimit - below;
    const spaceAbove = above - topLimit;
    const useAbove = (ready && height <= spaceAbove) || spaceAbove > spaceBelow;
    preview.style.left = left - map.left + 'px';
    preview.style.top = useAbove ? '' : below - map.top + 'px';
    preview.style.bottom = useAbove ? map.bottom - above + 'px' : '';
    preview.style.maxHeight = Math.max(0, useAbove ? spaceAbove : spaceBelow) + 'px';
  }

  function show(place: Place, anchorRect: () => DOMRect | undefined, trigger?: HTMLElement) {
    const target = trigger ?? place.id;
    if (current === target) {
      window.clearTimeout(dismissTimer);
      return;
    }
    hide();
    current = target;
    const overTarget = () => trigger ? trigger.isConnected && trigger.matches(':hover') : localityUnderPointer === target;
    showTimer = window.setTimeout(async () => {
      if (!overTarget()) {
        hide();
        return;
      }
      prefetch?.(place);
      const locality = isPopulatedPlace(place);
      preview.toggleAttribute('data-locality', locality);
      const heading = element('div', 'map-preview-heading');
      const title = element('button', 'map-preview-name', place.name);
      title.type = 'button';
      const openPlace = (event: MouseEvent) => showDetails(place, event.detail === 0);
      title.addEventListener('click', openPlace);
      const notice = element('p', 'muted');
      notice.setAttribute('role', 'status');
      const directions = iconAction('corner-up-right', 'Directions to ' + place.name, () => {
        hide();
        directionsTo(place);
      }, '', 'Directions');
      const actions = element('div', 'map-preview-actions');
      actions.append(directions);
      heading.append(title);
      if (!locality) {
        actions.append(saveButton(place, notice));
        heading.append(actions);
      }
      const rating = element('p', 'map-preview-rating');
      rating.hidden = true;
      const metadata = element('p', 'map-preview-meta');
      const captionSubtitle = element('span');
      function showMetadata(record: Place) {
        if (locality) {
          metadata.textContent = captionSubtitle.textContent = localitySubtitle(record);
          return;
        }
        metadata.replaceChildren(kindLabel(record));
        if (record.priceLevel) metadata.append(' · ' + '$'.repeat(record.priceLevel));
        appendWheelchairAccess(metadata, record.wheelchair);
        if (record.address) metadata.append(' · ' + record.address);
      }
      showMetadata(place);
      const hours = element('p', 'map-preview-hours');
      hours.hidden = true;
      const body = element('div', 'map-preview-body');
      if (locality) {
        const identity = element('div', 'map-locality-identity');
        identity.append(heading, metadata);
        const open = element('button', 'text-button', 'View details');
        open.type = 'button';
        open.addEventListener('click', openPlace);
        const footer = element('div', 'map-locality-actions');
        footer.append(open, actions);
        body.append(identity, footer);
      } else body.append(heading, rating, metadata, hours, notice);
      preview.replaceChildren(body);
      const isCurrent = () => body.isConnected && (!trigger || trigger.isConnected);

      const detailsReady = placeDetails(place).catch(() => place).then(async (record) => {
        if (!isCurrent()) return;
        showMetadata(record);
        const label = await previewHoursLabel(record, openingHoursLabel);
        if (!isCurrent()) return;
        if (label) {
          hours.append(label);
          hours.hidden = false;
        }
        const photos = await coverPhotos(record);
        if (!photos.length || !isCurrent()) return;
        const gallery = await createPreviewGallery({
          name: place.name, photos, captionSubtitle: locality ? captionSubtitle : undefined, openPlace, isCurrent,
        });
        if (gallery && isCurrent()) {
          preview.prepend(gallery);
        }
      }).catch(() => {});
      const ratingReady = (locality ? Promise.resolve(undefined) : placeRating(place).catch(() => undefined)).then((summary) => {
        if (!summary || !isCurrent()) return;
        const star = element('span', 'map-preview-star', '★');
        star.setAttribute('aria-hidden', 'true');
        rating.append(star, ' ' + summary.score + ' / 5 · ' + summary.count + (summary.count === 1 ? ' review' : ' reviews'));
        rating.hidden = false;
      });
      // Late data can expand the card away from its anchor.
      let revealTimer: number | undefined;
      const ready = await Promise.race([
        Promise.all([detailsReady, ratingReady]).then(() => true),
        new Promise<false>((resolve) => { revealTimer = window.setTimeout(() => resolve(false), 500); }),
      ]);
      window.clearTimeout(revealTimer);
      if (!isCurrent() || !overTarget()) {
        if (body.isConnected) hide();
        return;
      }
      const anchor = anchorRect();
      if (!anchor) {
        hide();
        return;
      }
      preview.hidden = false;
      position(anchor, ready);
    }, 160);
  }

  preview.addEventListener('pointerenter', () => window.clearTimeout(dismissTimer));
  preview.addEventListener('pointerleave', dismissSoon);
  window.addEventListener('resize', hide);
  return {
    show: (place, trigger, anchor) => show(place, () => anchor.getBoundingClientRect(), trigger),
    row: (place, trigger, anchor) => show(place, anchor, trigger),
    hide,
    leave(trigger) { if (trigger === current) dismissSoon(); },
    locality(hit) {
      if (hit) {
        show(hit.place, () => hit.anchor);
        localityUnderPointer = hit.place.id;
      } else if (localityUnderPointer !== undefined) {
        if (current === localityUnderPointer) dismissSoon();
        localityUnderPointer = undefined;
      }
    },
  };
}
