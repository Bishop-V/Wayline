import type { PlacePhoto } from './places';
import { photoAttribution, setPlacePhoto } from './place-photos';
import { element, iconAction } from './ui';

const slideDuration = 240;

type PreviewGalleryOptions = {
  name: string;
  photos: PlacePhoto[];
  captionSubtitle?: HTMLElement;
  openPlace: (event: MouseEvent) => void;
  isCurrent: () => boolean;
};

export async function createPreviewGallery({ name, photos, captionSubtitle, openPlace, isCurrent }: PreviewGalleryOptions) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const gallery = element('div', 'map-preview-gallery');
  const photoButton = element('button', 'map-preview-photo');
  photoButton.type = 'button';
  photoButton.setAttribute('aria-label', 'Open details for ' + name);
  photoButton.addEventListener('click', openPlace);
  const strip = element('span', 'map-preview-photo-strip');
  photoButton.append(strip);
  const progress = element('span', 'map-locality-progress');
  if (captionSubtitle) {
    const caption = element('span', 'map-locality-caption');
    caption.append(element('strong', '', name), captionSubtitle);
    if (photos.length > 1) {
      progress.setAttribute('aria-hidden', 'true');
      progress.style.setProperty('--photo-count', String(photos.length));
      progress.style.setProperty('--photo-slide-duration', slideDuration + 'ms');
      progress.append(...photos.map(() => element('span')));
      caption.append(progress);
    }
    photoButton.append(caption);
  }
  const credit = element('div', 'map-preview-credit');
  let index = -1;
  let firstIndex = 0;
  let lastIndex = photos.length - 1;
  let request = 0;
  let slideFinished: Promise<void> | undefined;
  const previous = iconAction('chevron-left', 'Previous preview photo', () => void showPhoto(index - 1, -1), 'map-preview-photo-nav');
  const next = iconAction('chevron-right', 'Next preview photo', () => void showPhoto(index + 1, 1), 'map-preview-photo-nav');
  previous.hidden = true;
  next.hidden = true;
  gallery.append(photoButton, previous, next, credit);

  function setArrow(arrow: HTMLButtonElement, other: HTMLButtonElement, available: boolean) {
    arrow.setAttribute('aria-disabled', String(!available));
    if (available) {
      arrow.hidden = false;
      return;
    }
    const hideArrow = () => {
      if (arrow.matches(':focus-visible')) (other.hidden ? photoButton : other).focus({ preventScroll: true });
      arrow.hidden = true;
    };
    if (slideFinished) void slideFinished.then(hideArrow);
    else hideArrow();
  }

  async function showPhoto(start: number, step: number) {
    const arrow = step < 0 ? previous : next;
    if (arrow.getAttribute('aria-disabled') === 'true') return;
    const token = ++request;
    for (let i = start; i >= firstIndex && i <= lastIndex; i += step) {
      const photo = photos[i];
      const image = element('img');
      image.alt = '';
      image.decoding = 'async';
      setPlacePhoto(image, photo);
      const loaded = await image.decode().then(() => true, () => false);
      await slideFinished;
      if (token !== request || !isCurrent()) return;
      if (!loaded) continue;
      index = i;
      const outgoing = strip.firstElementChild;
      if (!outgoing) firstIndex = i;
      if (outgoing && !reducedMotion.matches) {
        const forward = step > 0;
        strip.replaceChildren(...(forward ? [outgoing, image] : [image, outgoing]));
        const animation = strip.animate(
          forward ? [{ transform: 'translateX(0)' }, { transform: 'translateX(-100%)' }]
            : [{ transform: 'translateX(-100%)' }, { transform: 'translateX(0)' }],
          { duration: slideDuration, easing: 'ease-in-out', fill: 'both' },
        );
        slideFinished = animation.finished.catch(() => {}).then(() => {
          strip.replaceChildren(image);
          animation.cancel();
          slideFinished = undefined;
        });
      } else strip.replaceChildren(image);
      credit.replaceChildren(...photoAttribution(photo));
      progress.style.setProperty('--photo-index', String(i));
      setArrow(previous, next, i > firstIndex);
      setArrow(next, previous, i < lastIndex);
      return;
    }
    if (step < 0) {
      firstIndex = index;
      setArrow(previous, next, false);
    } else {
      lastIndex = index;
      setArrow(next, previous, false);
    }
  }

  await showPhoto(0, 1);
  return index >= 0 && isCurrent() ? gallery : undefined;
}
