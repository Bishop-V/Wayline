// Photos section on a place's Overview: Commons photos (including new uploads),
// Panoramax street-level pictures, and the "Add photo" flow to Wikimedia Commons, or the way
// to its own upload page where the site has no Wikimedia app.
import './place-media.css';
import { withScrollArrows } from './scroll-arrows';
import { createElement, ImagePlus, LogOut, X, type IconNode } from 'lucide';
import {
  acceptedImageTypes, cleanFileName, commonsUploadPage, exifDate, fileDescriptionPage, fileExtension, isIsoDate, localIsoDate, parseCategories,
  suggestedFileName, uploadSummary, validWikidata, type CommonsPlace,
} from './commons-file';
import { liveCommonsPhotos, livePhotosEnabled, wikidataCategory } from './commons-live';
import { panoramaxEnabled, streetPictures, type StreetPicture } from './panoramax';
import { setPlacePhoto } from './place-photos';
import { placeReference, type Place, type PlacePhoto } from './places';
import { element, externalLink, message } from './ui';
import { rememberUpload } from './uploaded-photos';
import {
  beginSignIn, currentSession, resumesUploadFor, signInReturn, signOut, uploadsEnabled, uploadsOnCommons, type WikimediaSession,
} from './wikimedia-auth';

type OpenGallery = (photos: PlacePhoto[], index: number, trigger: HTMLButtonElement) => void;

const maxUploadBytes = 100 * 1024 * 1024;
const areaKinds = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'quarter', 'neighbourhood', 'locality', 'county', 'state', 'region', 'country']);
let sectionCount = 0;

function glyph(node: IconNode) {
  const svg = createElement(node);
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('lucide');
  return svg;
}

function button(text: string, className: string, click: () => void, node?: IconNode) {
  const control = element('button', className);
  control.type = 'button';
  if (node) control.append(glyph(node));
  control.append(text);
  control.addEventListener('click', click);
  return control;
}

function whenVisible(target: HTMLElement, callback: () => void) {
  if (!('IntersectionObserver' in window)) {
    callback();
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    callback();
  }, { rootMargin: '240px 0px' });
  observer.observe(target);
}

function commonsPlace(place: Place): CommonsPlace {
  return { name: place.name, point: place.point, osm: place.osm, wikidata: place.wikidata, area: place.area };
}

function returnHash(place: Place, reference?: string) {
  const [lon, lat] = place.point;
  const params = new URLSearchParams({ pin: lat.toFixed(6) + ',' + lon.toFixed(6) });
  if (reference) params.set('place', reference);
  return params.toString();
}

function wantsStreetPictures(place: Place) {
  return !place.kind.split(';').some((kind) => areaKinds.has(kind.trim())) && !(place.areaM2 && place.areaM2 > 200_000);
}

export function renderPlaceMedia(container: HTMLElement, place: Place, photos: PlacePhoto[], openGallery: OpenGallery) {
  const reference = placeReference(place);
  const canUpload = (uploadsOnCommons() || uploadsEnabled()) && Boolean(reference);
  const streetLevel = panoramaxEnabled && wantsStreetPictures(place);
  if (!canUpload && !streetLevel && !(livePhotosEnabled && validWikidata(place.wikidata)) && photos.length < 2) return;
  const id = 'place-media-' + ++sectionCount;
  const section = element('section', 'place-media');
  section.setAttribute('aria-labelledby', id);
  const head = element('div', 'place-media-head');
  const title = element('h3', '', 'Photos');
  title.id = id;
  head.append(title);
  const strip = element('ul', 'place-media-strip');
  strip.setAttribute('aria-label', 'Photos of ' + place.name);
  const street = element('div', 'place-media-street');
  street.hidden = true;
  let gallery = photos;

  function showPhotos(list: PlacePhoto[]) {
    gallery = list;
    const items = list.slice(0, 12).map((photo, index) => {
      const item = element('li');
      const open = element('button', 'place-media-photo');
      open.type = 'button';
      open.setAttribute('aria-label', 'Open photo ' + (index + 1) + ' of ' + list.length);
      open.setAttribute('aria-haspopup', 'dialog');
      const image = element('img');
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      setPlacePhoto(image, photo);
      open.append(image);
      open.addEventListener('click', () => openGallery(gallery, index, open));
      item.append(open);
      return item;
    });
    strip.replaceChildren(...items);
    // A single photo is already the cover image at the top of the place.
    strip.hidden = list.length < 2 && photos.length > 0 || list.length === 0;
    empty.hidden = list.length > 0 || !canUpload;
    syncVisibility();
  }

  function syncVisibility() {
    section.hidden = !canUpload && strip.hidden && street.hidden;
  }

  const empty = element('p', 'place-media-empty muted', 'No photos yet. Add one you took here.');
  if (canUpload) {
    head.append(button('Add photo', 'text-button place-media-add', () => {
      openUploadDialog(place, reference!, addButton, () => refresh());
    }, ImagePlus));
  }
  const addButton = head.querySelector<HTMLButtonElement>('.place-media-add') ?? undefined;
  section.append(head, withScrollArrows(strip, 'photos'), empty, street);
  showPhotos(photos);
  container.append(section);

  function refresh() {
    if (!section.isConnected) return;
    void liveCommonsPhotos(place, reference, photos).then((found) => {
      if (section.isConnected && found.length) showPhotos([...found, ...photos]);
    }).catch(() => {});
  }

  // The section may start hidden, so wait for the Overview itself to be on screen.
  whenVisible(container, () => {
    refresh();
    if (streetLevel) {
      void streetPictures(place.point).then((pictures) => {
        if (!section.isConnected || !pictures.length) return;
        renderStreetPictures(street, pictures);
        syncVisibility();
      }).catch(() => {});
    }
  });
  if (canUpload && reference && resumesUploadFor(reference)) {
    queueMicrotask(() => openUploadDialog(place, reference, addButton, () => refresh(), true));
  }
}

function renderStreetPictures(street: HTMLElement, pictures: StreetPicture[]) {
  const heading = element('h4', '', 'Street level');
  const list = element('ul', 'place-media-street-list');
  for (const picture of pictures) {
    const item = element('li');
    const link = externalLink('', picture.viewer);
    const credit = [picture.author, picture.license].filter(Boolean).join(' · ');
    link.setAttribute('aria-label', 'Open street-level picture' + (picture.taken ? ' from ' + picture.taken : '') + ' on Panoramax');
    const image = element('img');
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.src = picture.thumbnail;
    link.append(image);
    item.append(link);
    if (credit || picture.taken) item.append(element('span', 'place-media-credit', [picture.taken, credit].filter(Boolean).join(' · ')));
    list.append(item);
  }
  const source = element('p', 'place-media-source muted');
  source.append('Street-level pictures from ', externalLink('Panoramax', 'https://panoramax.fr/'), ', shared by their photographers.');
  street.replaceChildren(heading, withScrollArrows(list, 'street-level pictures'), source);
  street.hidden = false;
}

function rulesList() {
  const rules = element('ul', 'commons-rules');
  for (const text of [
    'Upload only photos you took yourself.',
    'Your photo becomes public under CC BY-SA 4.0. Anyone can reuse it, even commercially, if they credit you, and the licence can’t be withdrawn later.',
    'Show the place. Photos where people, someone else’s artwork, posters or screens are the main subject can be deleted.',
    'Location and camera details saved in the file are published with it.',
  ]) rules.append(element('li', '', text));
  const more = element('p', 'muted commons-rules-more');
  more.append('Commons volunteers review uploads and remove photos that break ', externalLink('the licensing rules', 'https://commons.wikimedia.org/wiki/Commons:Licensing'),
    ' or fall outside ', externalLink('what Commons collects', 'https://commons.wikimedia.org/wiki/Commons:Project_scope'), '.');
  return [rules, more];
}

function field(labelText: string, control: HTMLElement, hint?: string) {
  const label = element('label', 'commons-field');
  label.append(element('span', 'commons-field-label', labelText), control);
  if (hint) label.append(element('span', 'commons-field-hint muted', hint));
  return label;
}

function openUploadDialog(place: Place, reference: string, trigger: HTMLButtonElement | undefined, uploaded: () => void, resumed = false) {
  document.querySelector('dialog.commons-upload')?.remove();
  const dialog = element('dialog', 'commons-upload');
  const titleId = 'commons-upload-title';
  dialog.setAttribute('aria-labelledby', titleId);
  const head = element('div', 'dialog-head');
  const heading = element('h2', '', 'Add a photo of ' + place.name);
  heading.id = titleId;
  const close = element('button', 'icon-button');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.append(glyph(X));
  close.addEventListener('click', () => dialog.close());
  head.append(heading, close);
  const body = element('div', 'commons-upload-body');
  const status = element('p', 'commons-status');
  status.setAttribute('role', 'status');
  dialog.append(head, body, status);
  dialog.addEventListener('close', () => {
    dialog.remove();
    trigger?.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();

  const setStatus = (text: string, tone: 'error' | 'info' | 'done' = 'info') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  function showSignIn(error?: string) {
    const intro = element('p', '', 'Photos you add are published on Wikimedia Commons, the free media library behind Wikipedia, with your own Wikimedia account.');
    const signIn = button('Sign in with Wikimedia', 'primary-button', () => {
      signIn.disabled = true;
      setStatus('Opening Wikimedia…');
      void beginSignIn(returnHash(place, reference), reference).catch(() => {
        signIn.disabled = false;
        setStatus('Wikimedia sign-in could not start. Please try again.', 'error');
      });
    });
    const account = element('p', 'muted');
    account.append('No account yet? ', externalLink('Create a free Wikimedia account', 'https://commons.wikimedia.org/wiki/Special:CreateAccount'),
      '. Wayline never sees your password.');
    body.replaceChildren(intro, ...rulesList(), signIn, account);
    if (error) setStatus(error, 'error');
    else setStatus('');
    signIn.focus();
  }

  function showForm(session: WikimediaSession) {
    const form = element('form', 'commons-form');
    form.noValidate = true;
    const file = element('input');
    file.type = 'file';
    file.accept = Object.keys(acceptedImageTypes).join(',');
    file.required = true;
    const preview = element('img', 'commons-preview');
    preview.alt = '';
    preview.hidden = true;
    const name = element('input');
    name.type = 'text';
    name.required = true;
    name.maxLength = 220;
    name.autocomplete = 'off';
    const description = element('textarea');
    description.rows = 3;
    description.required = true;
    description.value = [place.name, place.address].filter(Boolean).join(', ');
    const date = element('input');
    date.type = 'date';
    date.max = localIsoDate(Date.now());
    const categories = element('textarea');
    categories.rows = 2;
    categories.placeholder = 'One per line, for example: Cafés in Paris';
    const own = element('input');
    own.type = 'checkbox';
    own.required = true;
    const ownLabel = element('label', 'commons-own');
    ownLabel.append(own, element('span', '', 'I took this photo myself, and I agree to publish it under CC BY-SA 4.0.'));
    const submit = element('button', 'primary-button', 'Upload to Commons');
    submit.type = 'submit';
    const account = element('p', 'muted commons-account');
    account.append('Signed in as ', externalLink(session.username, 'https://commons.wikimedia.org/wiki/User:' + encodeURIComponent(session.username.replaceAll(' ', '_'))), ' · ',
      button('Sign out', 'text-button', () => {
        signOut();
        showSignIn();
      }, LogOut));
    const rules = element('details', 'commons-rules-details');
    rules.append(element('summary', '', 'What can I upload?'), ...rulesList());
    form.append(
      field('Photo', file, 'JPEG, PNG or WebP'), preview,
      field('File name on Commons', name, 'Describe what is shown, for example the place and the city.'),
      field('Description', description),
      field('Date taken', date),
      field('Categories', categories, 'Categories help people find the photo on Commons.'),
      rules, ownLabel, submit,
    );
    body.replaceChildren(form, account);
    setStatus('');
    let selected: File | undefined;
    let previewUrl: string | undefined;
    /** The date and name filled in for the chosen photo. Another photo replaces them unless the person changed them. */
    let filledDate = '';
    let filledName = '';
    dialog.addEventListener('close', () => { if (previewUrl) URL.revokeObjectURL(previewUrl); });

    void wikidataCategory(place.wikidata).then((category) => {
      if (category && !categories.value.trim()) categories.value = category;
    }).catch(() => {});

    file.addEventListener('change', async () => {
      selected = file.files?.[0];
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = undefined;
      preview.hidden = true;
      if (!selected) return;
      const extension = fileExtension(selected.type);
      if (!extension) {
        setStatus('Choose a JPEG, PNG or WebP photo.', 'error');
        selected = undefined;
        return;
      }
      if (selected.size > maxUploadBytes) {
        setStatus('This photo is larger than 100 MB. Please choose a smaller copy.', 'error');
        selected = undefined;
        return;
      }
      setStatus('');
      previewUrl = URL.createObjectURL(selected);
      preview.src = previewUrl;
      preview.hidden = false;
      const chosen = selected;
      const taken = selected.type === 'image/jpeg'
        ? exifDate(await selected.slice(0, 256 * 1024).arrayBuffer().catch(() => new ArrayBuffer(0))) : undefined;
      if (chosen !== selected) return;
      if (!date.value || date.value === filledDate) {
        filledDate = taken ?? localIsoDate(selected.lastModified || Date.now());
        date.value = filledDate;
      }
      const current = name.value === filledName ? '' : cleanFileName(name.value, extension);
      if (!current) filledName = suggestedFileName(commonsPlace(place), date.value, extension);
      name.value = current || filledName;
      if (!name.value.endsWith('.' + extension)) name.value = cleanFileName(name.value, extension);
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const extension = selected && fileExtension(selected.type);
      const filename = extension ? cleanFileName(name.value, extension) : '';
      const text = description.value.trim();
      if (!selected || !extension) return fail('Choose a photo to upload.', file);
      if (!filename || filename.length < 10) return fail('Give the file a descriptive name of at least a few words.', name);
      if (text.length < 5) return fail('Add a short description of what the photo shows.', description);
      if (date.value && !isIsoDate(date.value)) return fail('Enter the date the photo was taken.', date);
      if (!own.checked) return fail('Confirm that you took this photo yourself.', own);
      name.value = filename;
      const details = { description: text, date: date.value, author: session.username, categories: parseCategories(categories.value), place: commonsPlace(place) };
      form.inert = true;
      submit.disabled = true;
      setStatus('Uploading to Wikimedia Commons…');
      // Loaded here, so a first visit doesn't download it.
      let upload: typeof import('./commons-upload') | undefined;
      try {
        upload = await import('./commons-upload');
        const result = await upload.uploadToCommons(session, selected, filename, fileDescriptionPage(details), uploadSummary(details.place));
        if (result.kind === 'warning') {
          form.inert = false;
          submit.disabled = false;
          setStatus(result.messages.join(' '), 'error');
          if (result.rename) name.focus();
          return;
        }
        rememberUpload(reference, result.title);
        await upload.describeUpload(session, result.title, text.split('\n')[0], place.wikidata);
        showDone(result.page);
        uploaded();
      } catch (error) {
        if (upload && error instanceof upload.SignInExpired) {
          showSignIn(error.message);
          return;
        }
        form.inert = false;
        submit.disabled = false;
        setStatus(upload ? message(error) : 'The upload didn’t load. Check your connection and try again.', 'error');
      }
    });

    function fail(text: string, control: HTMLElement) {
      setStatus(text, 'error');
      control.focus();
    }
    file.focus();
  }

  function showDone(page: string) {
    const done = element('p', '');
    done.append('Your photo is on Wikimedia Commons. ', externalLink('View it on Commons', page),
      '. It shows here now, and for everyone once Commons and Wayline update.');
    const actions = element('div', 'commons-done-actions');
    actions.append(
      button('Add another', 'text-button', () => {
        const session = currentSession();
        if (session) showForm(session);
        else showSignIn();
      }),
      button('Done', 'primary-button', () => dialog.close()),
    );
    body.replaceChildren(done, actions);
    setStatus('Uploaded.', 'done');
    actions.querySelector<HTMLButtonElement>('.primary-button')?.focus();
  }

  function showCommons() {
    const intro = element('p', '', 'Your photo is uploaded on Wikimedia Commons, and shows on this place once Commons and Wikidata link it.');
    const open = externalLink('Continue to Commons', commonsUploadPage(place));
    open.className = 'primary-button';
    open.addEventListener('click', () => dialog.close());
    body.replaceChildren(intro, open);
    open.focus();
    void wikidataCategory(place.wikidata).then((category) => {
      if (category) open.href = commonsUploadPage(place, category);
    }).catch(() => {});
  }

  if (uploadsOnCommons()) {
    showCommons();
    return;
  }
  const session = currentSession();
  if (session) {
    showForm(session);
  } else if (resumed && signInReturn) {
    setStatus('Finishing Wikimedia sign-in…');
    signInReturn.then(showForm, (error) => showSignIn(message(error)));
  } else {
    showSignIn();
  }
}
