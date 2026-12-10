import type { Theme } from './map-style';
import { setPlacePhoto, photoAttribution } from './place-photos';
import type { Place, PlacePhoto, Point } from './places';
import { createPhotoZoom } from './photo-zoom';
import { onMap } from './region';
import { byId, drawIcons, element, icon, setControlLabel } from './ui';

type PhotoViewerOptions = {
  theme: () => Theme;
  copyLink: (url: string, button: HTMLButtonElement) => void;
  showMap: () => void;
  exit: () => void;
  search: (query: string) => void;
};

type Gallery = { name: string; point: Point; photos: PlacePhoto[]; index: number };

function photoDateLabel(value?: string) {
  if (!value || !/^\d{4}(?:-\d{2}){0,2}$/.test(value)) return '';
  const date = new Date(value);
  if (!Number.isFinite(+date)) return '';
  return 'Taken ' + date.toLocaleDateString(undefined, {
    year: 'numeric', month: value.length > 4 ? 'short' : undefined,
    day: value.length > 7 ? 'numeric' : undefined, timeZone: 'UTC',
  });
}

export function createPhotoViewer(options: PhotoViewerOptions) {
  const dialog = byId<HTMLDialogElement>('photo-viewer');
  const rail = byId('photo-viewer-rail');
  const galleryToggle = byId('photo-gallery-toggle');
  const location = byId('photo-viewer-location');
  const inset = byId('photo-viewer-map');
  const insetAttribution = byId('photo-map-attribution');
  const insetFits = matchMedia('(min-width: 740px)');
  const searchInput = byId<HTMLInputElement>('photo-viewer-query');
  const thumbnails = byId('photo-viewer-thumbnails');
  const showZoomablePhoto = createPhotoZoom(byId('photo-viewer-stage'), byId('photo-viewer-navigator'),
    byId<HTMLButtonElement>('photo-zoom-in'), byId<HTMLButtonElement>('photo-zoom-out'));
  let gallery: Gallery | undefined;
  let insetRequest: { gallery: Gallery; theme: Theme } | undefined;

  function showPhoto(index: number) {
    if (!gallery) return;
    const { name, photos } = gallery;
    gallery.index = (index + photos.length) % photos.length;
    const photo = photos[gallery.index];
    const image = element('img');
    image.alt = name;
    image.decoding = 'async';
    setPlacePhoto(image, photo);
    showZoomablePhoto(image);
    byId('photo-viewer-credit').replaceChildren(...photoAttribution(photo));
    const date = byId('photo-viewer-date');
    date.textContent = photoDateLabel(photo.taken);
    date.hidden = !date.textContent;
    byId('photo-position').textContent = (gallery.index + 1) + ' of ' + photos.length;
    thumbnails.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const selected = thumbnails.children[gallery.index];
    selected.setAttribute('aria-current', 'true');
    if (dialog.open) selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function movePhoto(step: number) {
    if (gallery && gallery.photos.length > 1) showPhoto(gallery.index + step);
  }

  function resetInset() {
    insetRequest = undefined;
    inset.querySelector('canvas')?.remove();
    location.removeAttribute('data-preview-ready');
    insetAttribution.hidden = true;
  }

  function drawInset() {
    if (!gallery || !dialog.open || !insetFits.matches || !onMap(gallery.point)) return;
    const theme = options.theme();
    if (insetRequest?.gallery === gallery && insetRequest.theme === theme) return;
    const request = { gallery, theme };
    insetRequest = request;
    const canvas = element('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    void import('./photo-map').then(({ drawPhotoMap }) => drawPhotoMap(canvas, request.gallery.point, theme)).then((drawn) => {
      if (insetRequest !== request || !dialog.open) return;
      if (!drawn) {
        insetRequest = undefined;
        return;
      }
      inset.prepend(canvas);
      location.setAttribute('data-preview-ready', '');
      insetAttribution.hidden = false;
    }).catch(() => {
      if (insetRequest === request) insetRequest = undefined;
    });
  }

  function setCollapsed(collapsed: boolean) {
    dialog.toggleAttribute('data-gallery-collapsed', collapsed);
    galleryToggle.setAttribute('aria-expanded', String(!collapsed));
    setControlLabel(galleryToggle, collapsed ? 'Show photo gallery' : 'Hide photo gallery');
    galleryToggle.replaceChildren(icon(collapsed ? 'chevron-right' : 'chevron-left'));
    drawIcons(galleryToggle);
  }

  function open({ name, point }: Place, photos: PlacePhoto[], trigger: HTMLButtonElement, start = 0) {
    if (!photos.length) return;
    gallery = { name, point, photos, index: 0 };
    resetInset();
    setCollapsed(false);
    byId('photo-viewer-title').textContent = name;
    searchInput.value = name;
    byId('photo-viewer-controls').hidden = photos.length < 2;
    thumbnails.replaceChildren(...photos.map((photo, index) => {
      const button = element('button');
      button.type = 'button';
      button.setAttribute('aria-label', 'Show photo ' + (index + 1) + ' of ' + photos.length);
      button.addEventListener('click', () => showPhoto(index));
      const thumbnail = element('img');
      thumbnail.alt = '';
      thumbnail.loading = 'lazy';
      setPlacePhoto(thumbnail, photo);
      button.append(thumbnail);
      return button;
    }));
    showPhoto(Math.min(Math.max(0, start), photos.length - 1));
    trigger.focus({ preventScroll: true });
    dialog.showModal();
    drawInset();
  }

  galleryToggle.addEventListener('click', () => setCollapsed(!dialog.hasAttribute('data-gallery-collapsed')));
  const share = byId<HTMLButtonElement>('photo-share');
  share.addEventListener('click', () => {
    if (gallery) options.copyLink(gallery.photos[gallery.index].source, share);
  });
  insetFits.addEventListener('change', drawInset);
  inset.addEventListener('click', () => {
    dialog.close();
    options.showMap();
  });
  byId('photo-previous').addEventListener('click', () => movePhoto(-1));
  byId('photo-next').addEventListener('click', () => movePhoto(1));
  byId('photo-viewer-back').addEventListener('click', () => dialog.close());
  byId('photo-viewer-exit').addEventListener('click', () => {
    dialog.close();
    options.exit();
  });
  byId('photo-viewer-search').addEventListener('submit', (event) => {
    event.preventDefault();
    const query = searchInput.value.trim();
    if (!query) {
      searchInput.focus();
      return;
    }
    dialog.close();
    options.search(query);
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.target === searchInput || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    movePhoto(event.key === 'ArrowLeft' ? -1 : 1);
  });

  return {
    dialog, open,
    showRail(visible: boolean) {
      rail.hidden = !visible;
      dialog.toggleAttribute('data-gallery-rail', visible);
    },
    refreshTheme() {
      if (!dialog.open) return;
      resetInset();
      drawInset();
    },
  };
}
