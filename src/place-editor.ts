// "Add a missing place": a simple, guided way for someone who has never edited OpenStreetMap to add a place.
// The pin stays in the middle of the map while the person moves the map under it, as in Every Door and Google Maps.
// Then they pick what it is in everyday words, answer a few questions, check it isn't already on the map,
// and review exactly what will be saved. People who aren't signed in can send it as a public Note instead.
import {
  addPlacesEnabled, contributionError, createNote, createPlace, featuresNear, featureUrl, loadElement, loginAvailable,
  metresBetween, movePlace, movePlacesEnabled, nodePoint, notesEnabled, OsmError, onSessionChange, signedInUser, signIn,
  signOut, testServer,
} from './osm-api';
import type { LoadedElement, NearbyFeature, Point } from './osm-api';
import { hoursEditor } from './hours-editor';
import { mapOffset } from './map-renderer';
import {
  answerLabel, loadPlaceTypes, looksLikeDuplicate, nameWarnings, newPlaceTags, searchPlaceTypes, typeForTags,
} from './place-types';
import type { Answers, PlaceType, PlaceTypes, TypeQuestion } from './place-types';
import { labelled, questionControl, select } from './type-questions';
import { osmButtonLogo } from './osm-logo';
import { refreshPlace } from './place-refresh';
import { element, externalLink, icon, iconAction } from './ui';
import { countryAt, phoneBox } from './phone';
import type { PhoneResult } from './phone';

export type MapPicker = {
  viewport(): { center: Point; zoom: number };
  /** Centres the map on a point. keepMarker leaves a marker there, such as where a place to move is now. */
  focus(point: Point, keepMarker?: boolean): void;
  clearMarker(): void;
  zoomIn(): void;
  onMoveEnd(callback: () => void): void;
};
export type EditorHooks = {
  map(): MapPicker | undefined;
  /** Opens a place that is already on OpenStreetMap, when the person finds it was there all along. */
  openFeature(feature: string, point: Point, name?: string): void;
  /** Clears whatever the app shows over the map before the pin appears. */
  beforeStart?(): void;
};

/** Close enough that one screen pixel is about a metre, so the pin lands on the right building. */
export const placeZoom = 17;
const duplicateMetres = 60;
/** Smaller moves than this are the same spot. */
const moveMinimumMetres = 2;
/** Moves longer than this get a warning that it might be a different branch. */
export const moveWarnMetres = 50;
/** Moves longer than this go to local mappers as a note instead. */
export const moveLimitMetres = 500;
const inPersonRule = 'Add what you know firsthand, or what the place itself publishes, like its own website or signs. Please don’t copy from other maps or directories, such as Google Maps.';
const stepFree: [string, string][] = [['', 'Not sure'], ['yes', 'Yes'], ['limited', 'Partly'], ['no', 'No']];

type Picking = { stop(): void; update(): void };
let picking: Picking | undefined;
let listening = false;

export function isPicking() {
  return picking !== undefined;
}

export function stopPicking() {
  picking?.stop();
  picking = undefined;
}

function button(text: string, click: () => void, className = 'text-button') {
  const control = element('button', className, text);
  control.type = 'button';
  control.addEventListener('click', click);
  return control;
}

type PickerOptions = {
  title: string;
  /** What to do once zoomed in close, such as "Move the map so the pin sits on the place's entrance". */
  hint: string;
  start?: Point;
  /** Leaves a marker on the starting point while the pin moves, to show where the place is now. */
  markStart?: boolean;
  /** An extra line under the hint for the spot under the pin, such as how far it is from where the place is now. */
  describe?(point: Point): string;
  pick(point: Point): void;
};

/** Shows the fixed pin and the "Use this spot" card. Moving the map moves the spot under the pin. */
function startPicker(hooks: EditorHooks, options: PickerOptions) {
  const map = hooks.map();
  const mapElement = document.getElementById('map');
  const stage = mapElement?.parentElement;
  if (!map || !mapElement || !stage) return;
  stopPicking();
  hooks.beforeStart?.();
  if (options.start) map.focus(options.start, options.markStart);

  const target = element('div', 'place-picker-target');
  target.setAttribute('aria-hidden', 'true');
  target.append(icon('map-pin'));
  const card = element('section', 'place-picker');
  card.setAttribute('aria-labelledby', 'place-picker-title');
  const title = element('h2', '', options.title);
  title.id = 'place-picker-title';
  title.tabIndex = -1;
  const hint = element('p', 'place-picker-hint');
  hint.setAttribute('aria-live', 'polite');
  const zoom = button('Zoom in', () => map.zoomIn(), 'place-picker-zoom');
  zoom.prepend(icon('zoom-in'));
  const use = button('Use this spot', () => {
    const { center, zoom: level } = map.viewport();
    if (level < placeZoom - 0.01) return;
    stopPicking();
    options.pick(center);
  }, 'primary-button');
  const cancel = button('Cancel', () => stopPicking());
  const actions = element('div', 'place-picker-actions');
  actions.append(zoom, use, cancel);
  card.append(title, hint, actions);
  stage.append(target, card);

  const place = () => {
    const box = mapElement.getBoundingClientRect();
    const frame = stage.getBoundingClientRect();
    const [x, y] = mapOffset();
    target.style.left = `${box.left - frame.left + box.width / 2 + x}px`;
    target.style.top = `${box.top - frame.top + box.height / 2 + y}px`;
  };
  const update = () => {
    place();
    const { center, zoom: level } = map.viewport();
    const close = level >= placeZoom - 0.01;
    use.disabled = !close;
    zoom.hidden = close;
    const extra = close && options.describe ? ' ' + options.describe(center) : '';
    hint.textContent = (close ? options.hint + ', then choose Use this spot.'
      : 'Zoom in close to the place, then move the map so the pin sits on its entrance.') + extra;
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') stopPicking();
  };
  window.addEventListener('resize', place);
  document.addEventListener('keydown', keys);
  if (!listening) {
    listening = true;
    map.onMoveEnd(() => picking?.update());
  }
  picking = {
    update,
    stop() {
      window.removeEventListener('resize', place);
      document.removeEventListener('keydown', keys);
      target.remove();
      card.remove();
      if (options.markStart) map.clearMarker();
    },
  };
  update();
  title.focus({ preventScroll: true });
}

/** "Add a missing place": choose the spot, then the guided steps. */
export function startAddPlace(hooks: EditorHooks, near?: Point) {
  if (!addPlacesEnabled) return;
  startPicker(hooks, {
    title: 'Add a missing place',
    hint: 'Move the map so the pin sits on the place’s entrance',
    start: near,
    pick: (point) => openAddDialog(hooks, point),
  });
}

export type PlaceToMove = { feature: string; name: string; point: Point };

/** "Fix where it is": the pin starts on the place, and the person moves the map until it sits on the real spot. */
export function startMovePlace(hooks: EditorHooks, place: PlaceToMove) {
  if (!movePlacesEnabled) return;
  startPicker(hooks, {
    title: 'Move ' + place.name,
    hint: 'Move the map so the pin sits on the entrance of ' + place.name,
    start: place.point,
    markStart: true,
    describe: (point) => {
      const metres = metresBetween(place.point, point);
      return metres < moveMinimumMetres ? 'The pin is where the place is now.' : `That’s ${distanceText(metres)} ${direction(place.point, point)} of where it is now.`;
    },
    pick: (point) => openMoveDialog(hooks, place, point),
  });
}

export function distanceText(metres: number) {
  return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`;
}

/** Compass direction from one point to another, in words. */
export function direction([lon1, lat1]: Point, [lon2, lat2]: Point) {
  const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  const angle = (Math.atan2(x, lat2 - lat1) * 180 / Math.PI + 360) % 360;
  return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(angle / 45) % 8];
}

/** Answers already implied by the kind of place, such as "Coffee Shop" for a coffeehouse's cuisine. */
export function startingAnswers(types: PlaceTypes, type: PlaceType): Answers {
  const answers: Answers = {};
  const tags = { ...type.tags, ...type.add };
  for (const id of type.fields ?? []) {
    const question = types.fields[id];
    const value = question && tags[question.key];
    if (!value) continue;
    answers[id] = question.type === 'list' ? value.split(';') : value;
  }
  return answers;
}

type Draft = {
  type?: PlaceType;
  name: string;
  answers: Answers;
  hours: string;
  phone: string;
  website: string;
  wheelchair: string;
  survey: boolean;
  comment?: string;
};

/** The extra tags asked of places people visit. */
function visitTags(draft: Draft) {
  return { opening_hours: draft.hours, phone: draft.phone, website: draft.website, wheelchair: draft.wheelchair };
}

/** Plain-language lines describing a new place, for the review screen and for Notes. */
export function describeDraft(types: PlaceTypes, draft: Draft & { type: PlaceType }) {
  const lines: [string, string][] = [['What it is', draft.type.name]];
  if (draft.name.trim()) lines.push(['Name', draft.name.trim()]);
  for (const id of draft.type.fields ?? []) {
    const question = types.fields[id];
    const answer = draft.answers[id];
    if (!question || answer === undefined || answer === '' || (Array.isArray(answer) && !answer.length)) continue;
    const values = Array.isArray(answer) ? answer : [answer];
    lines.push([question.label, values.map((value) => answerLabel(question, value)).join(', ')]);
  }
  if (draft.hours.trim()) lines.push(['Opening hours', draft.hours.trim()]);
  if (draft.phone.trim()) lines.push(['Phone', draft.phone.trim()]);
  if (draft.website.trim()) lines.push(['Website', draft.website.trim()]);
  const access = stepFree.find(([value]) => value && value === draft.wheelchair);
  if (access) lines.push(['Step-free entry', access[1]]);
  return lines;
}

/** The hint in the empty "Describe your change" box. The person writes the description themselves. */
export function commentExample(type: PlaceType, name: string) {
  const kind = type.name.toLowerCase();
  return 'For example: ' + (name.trim() ? `added ${kind} ${name.trim()}, seen on a walk today` : `added the ${kind} I saw today`);
}

const commentNeeded = 'Describe your change in your own words. Other mappers see it with your edit.';

function noteText(types: PlaceTypes, draft: Draft & { type: PlaceType }) {
  const details = describeDraft(types, draft).map(([label, value]) => `${label}: ${value}`).join('\n');
  return `Missing place, seen in person by a visitor:\n${details}\n\nThe note is at the place’s location. Sent from Wayline.`;
}

let modal: HTMLDialogElement | undefined;
let stopListening: (() => void) | undefined;

function editorDialog() {
  if (modal?.isConnected) return modal;
  modal = element('dialog', 'contribute-dialog place-editor-dialog');
  modal.setAttribute('aria-labelledby', 'place-editor-title');
  modal.addEventListener('close', () => {
    stopListening?.();
    stopListening = undefined;
  });
  document.body.append(modal);
  return modal;
}

/** The guided steps after the spot is chosen: what it is, a few details, a duplicate check and a review. */
export function openAddDialog(hooks: EditorHooks, point: Point) {
  const dialog = editorDialog();
  const head = element('div', 'dialog-head');
  const title = element('h2', '', 'Add a missing place');
  title.id = 'place-editor-title';
  head.append(title, iconAction('x', 'Close', () => dialog.close(), 'icon-button'));
  const banner = element('p', 'place-editor-test');
  banner.textContent = 'Test server: what you save here is thrown away and never reaches the real map.';
  const body = element('div', 'contribute-body');
  const status = element('p', 'contribute-status');
  status.setAttribute('role', 'status');
  dialog.replaceChildren(head, ...(testServer ? [banner] : []), body, status);
  const setStatus = (text: string, link?: [string, string]) => {
    status.replaceChildren(text);
    if (link) status.append(' ', externalLink(link[0], link[1]));
  };
  const draft: Draft = { name: '', answers: {}, hours: '', phone: '', website: '', wheelchair: '', survey: false };
  let types: PlaceTypes | undefined;
  let nearby: Promise<NearbyFeature[]> | undefined;
  /** Asks OpenStreetMap what is near the pin once, and again if that failed. */
  const findNearby = () => {
    const search = nearby ??= featuresNear(point, duplicateMetres);
    search.catch(() => { if (nearby === search) nearby = undefined; });
    return search;
  };
  let reviewWarning: string | undefined;
  let step: 'type' | 'details' | 'nearby' | 'review' | 'done' = 'type';

  const actions = (...controls: HTMLElement[]) => {
    const row = element('div', 'contribute-actions');
    row.append(...controls);
    return row;
  };
  const render = (...children: HTMLElement[]) => {
    body.replaceChildren(...children);
  };

  function chooseType() {
    step = 'type';
    if (!types) return;
    const loaded = types;
    const search = element('input', 'place-editor-search');
    search.type = 'search';
    search.autocomplete = 'off';
    search.placeholder = 'For example: coffee, dentist, bench';
    search.setAttribute('aria-controls', 'place-editor-types');
    const list = element('ul', 'place-editor-types');
    list.id = 'place-editor-types';
    const fill = () => {
      const found = searchPlaceTypes(loaded, search.value);
      list.replaceChildren(...found.map((type) => {
        const item = element('li');
        item.append(button(type.name, () => {
          if (draft.type !== type) draft.answers = startingAnswers(loaded, type);
          draft.type = type;
          details();
        }, 'place-editor-type'));
        return item;
      }));
      if (!found.length) list.append(element('li', 'muted', 'Nothing matches yet. Try another word, or describe it in a note.'));
    };
    search.addEventListener('input', fill);
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      list.querySelector('button')?.click();
    });
    fill();
    const other = notesEnabled ? button('Can’t find it? Describe it in a note', () => describeInNote()) : undefined;
    render(labelled('What is it?', search), list, ...(other ? [other] : []));
    search.value = draft.type?.name ?? '';
    if (search.value) fill();
    search.focus();
  }

  function describeInNote(start = '') {
    const text = element('textarea');
    text.rows = 4;
    text.maxLength = 1800;
    text.required = true;
    text.value = start;
    text.placeholder = 'What is it called, and what kind of place is it?';
    const form = element('form', 'contribute-form');
    const send = element('button', 'primary-button', 'Send note');
    send.type = 'submit';
    const user = signedInUser();
    form.append(labelled('Describe the missing place', text), element('p', 'muted', user
      ? `Your note will be public and show your OpenStreetMap name, ${user.name}. Local mappers will add the place.`
      : 'Your note will be public. It won’t include your name. Local mappers will add the place.'),
    element('p', 'muted', inPersonRule), actions(send, button('Back', () => chooseType())));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!text.value.trim()) return;
      sendNote(text.value.trim() + '\n\nMissing place, sent from Wayline. The note is at the place’s location.', send);
    });
    render(form);
    text.focus();
  }

  function sendNote(text: string, control: HTMLButtonElement) {
    control.disabled = true;
    setStatus('Sending your note…');
    createNote(point, text).then(({ url }) => {
      step = 'done';
      render(element('p', '', 'Thanks. Your note is on OpenStreetMap, where local mappers can add the place.'));
      setStatus('', url ? ['View your note', url] : undefined);
    }, (error: unknown) => {
      control.disabled = false;
      if (error instanceof OsmError && (error.status === 401 || error.status === 403) && !signedInUser()) {
        setStatus('OpenStreetMap needs you to sign in to leave notes.');
      } else setStatus(contributionError(error));
    });
  }

  function details() {
    step = 'details';
    const type = draft.type;
    if (!types || !type) return chooseType();
    const loaded = types;
    void findNearby();
    const form = element('form', 'contribute-form');
    const kind = element('p', 'place-editor-kind');
    const reads: (() => void)[] = [() => {
      draft.name = name.value;
      draft.survey = survey.checked;
    }];
    /** Back to the kind of place, keeping what's been filled in so far. */
    const leave = () => {
      for (const read of reads) read();
      setStatus('');
      chooseType();
    };
    kind.append(element('strong', '', type.name), ' ', button('Change', leave));
    const name = element('input');
    name.maxLength = 255;
    name.autocomplete = 'off';
    name.value = draft.name;
    form.append(kind, labelled('Name', name, 'As written on its sign. Leave it empty if it has none.'));
    const phoneChecks: (() => PhoneResult)[] = [];
    for (const id of type.fields ?? []) {
      const question = loaded.fields[id];
      if (!question) continue;
      const [control, read] = questionControl(question, draft.answers[id]);
      form.append(control);
      reads.push(() => { draft.answers[id] = read(); });
    }
    let hours: ReturnType<typeof hoursEditor> | undefined;
    if (type.visit) {
      hours = hoursEditor(draft.hours);
      const phone = element('input');
      phone.type = 'tel';
      phone.maxLength = 255;
      phone.value = draft.phone;
      // Typed any normal way; saved in the format OpenStreetMap uses in the country where the pin is.
      const phoneCheck = phoneBox(phone, countryAt(point));
      phoneChecks.push(phoneCheck.check);
      const website = element('input');
      website.type = 'url';
      website.maxLength = 255;
      website.value = draft.website;
      website.placeholder = 'https://';
      const access = select(stepFree, draft.wheelchair);
      const phoneField = labelled('Phone', phone);
      phoneField.append(phoneCheck.message);
      form.append(hours.element, phoneField, labelled('Website', website), labelled('Step-free entry', access));
      const editor = hours;
      reads.push(() => {
        draft.hours = editor.value();
        draft.phone = phone.value;
        draft.website = website.value;
        draft.wheelchair = access.value;
      });
    }
    const survey = element('input');
    survey.type = 'checkbox';
    survey.required = true;
    survey.checked = draft.survey;
    const surveyLabel = element('label', 'contribute-check');
    surveyLabel.append(survey, ' I’ve been here and seen it myself');
    const next = element('button', 'primary-button', 'Next');
    next.type = 'submit';
    form.append(surveyLabel, element('p', 'muted', inPersonRule), actions(next, button('Back', leave)));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      for (const read of reads) read();
      const problem = hours?.problem();
      if (problem) return setStatus(problem);
      for (const check of phoneChecks) {
        const result = check();
        if (result.problem !== undefined) return setStatus(result.problem);
        draft.phone = result.value;
      }
      if (draft.website.trim() && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(draft.website.trim())) {
        return setStatus('Enter the full website address, starting with https://');
      }
      if (!draft.survey) return setStatus('Wayline only adds places that you have seen yourself.');
      setStatus('');
      checkNearby();
    });
    render(form);
    name.focus();
  }

  function checkNearby() {
    step = 'nearby';
    const type = draft.type;
    if (!types || !type) return chooseType();
    const loaded = types;
    render(element('p', 'muted', 'Checking OpenStreetMap for places nearby…'));
    findNearby().then((features) => {
      if (step !== 'nearby') return;
      const matches = features.filter(({ tags }) => looksLikeDuplicate(tags, type, draft.name)).slice(0, 5);
      if (!matches.length) return review();
      const list = element('ul', 'place-editor-nearby');
      for (const match of matches) {
        const kind = typeForTags(loaded, match.tags)?.name;
        const label = match.tags.name ?? kind ?? 'Unnamed place';
        const item = element('li');
        const pick = button('', () => {
          dialog.close();
          hooks.openFeature(match.feature, match.point, match.tags.name);
        }, 'place-editor-match');
        pick.append(element('strong', '', label), element('span', 'muted',
          `${kind && kind !== label ? kind + ' · ' : ''}${Math.round(match.distance)} m from your pin`));
        item.append(pick);
        list.append(item);
      }
      render(element('p', '', 'Is it one of these? It may already be on the map.'), list,
        actions(button('No, it’s a new place', () => review(), 'primary-button'), button('Back', () => details())));
    }, () => {
      if (step === 'nearby') review('Wayline couldn’t check OpenStreetMap for places nearby. Look around the map first so you don’t add it twice.');
    });
  }

  function review(warning?: string) {
    step = 'review';
    reviewWarning = warning;
    const type = draft.type;
    if (!types || !type) return chooseType();
    const loaded = types;
    const full = { ...draft, type };
    const tags = newPlaceTags(loaded, type, draft.name, draft.answers, visitTags(draft));
    const summary = element('ul', 'contribute-changes');
    for (const [label, value] of describeDraft(loaded, full)) {
      const item = element('li');
      item.append(element('strong', '', label), element('span', '', value));
      summary.append(item);
    }
    const location = element('li');
    location.append(element('strong', '', 'Where'), element('span', '', `At your pin, ${point[1].toFixed(5)}, ${point[0].toFixed(5)}`));
    summary.append(location);
    const raw = element('details', 'place-editor-tags');
    raw.append(element('summary', '', 'Show the OpenStreetMap tags'),
      element('pre', '', Object.entries(tags).map(([key, value]) => `${key}=${value}`).join('\n')));
    const warnings = [...(warning ? [warning] : []), ...nameWarnings(draft.name, type)];
    const notices = warnings.map((text) => element('p', 'place-editor-warning', text));
    const comment = element('input');
    comment.maxLength = 255;
    comment.required = true;
    comment.value = draft.comment ?? '';
    comment.placeholder = commentExample(type, draft.name);
    comment.addEventListener('input', () => { draft.comment = comment.value; });
    const user = signedInUser();
    const controls: HTMLElement[] = [];
    if (user) {
      const save = button('Save to OpenStreetMap', () => {
        const text = comment.value.trim();
        if (!text) {
          setStatus(commentNeeded);
          comment.focus();
          return;
        }
        save.disabled = true;
        setStatus('Saving to OpenStreetMap…');
        createPlace(point, tags, text, true).then((result) => {
          step = 'done';
          const where = testServer ? 'It’s on the OpenStreetMap test server now.' : 'It’s on OpenStreetMap now, and Wayline shows it after its next map update.';
          render(element('p', '', `Thanks for adding ${draft.name.trim() || 'this ' + type.name.toLowerCase()}. ${where}`));
          setStatus('', ['View it on OpenStreetMap', result.featureUrl ?? result.url]);
        }, (error: unknown) => {
          save.disabled = false;
          setStatus(contributionError(error));
        });
      }, 'primary-button');
      controls.push(save);
    } else if (loginAvailable) {
      const signInButton = button('Sign in with OpenStreetMap', () => {
        signIn().catch((error: unknown) => setStatus(contributionError(error)));
        setStatus('Finish signing in in the OpenStreetMap window.');
      }, 'primary-button');
      signInButton.prepend(osmButtonLogo());
      controls.push(signInButton);
    }
    if (!user && notesEnabled) {
      const note = button('Send as a note instead', () => sendNote(noteText(loaded, full), note));
      controls.push(note);
    }
    controls.push(button('Back', () => details()));
    const account = element('p', 'muted');
    if (user) {
      account.append(`It will be saved publicly under your OpenStreetMap account, ${user.name}. `,
        button('Sign out', () => { void signOut().then(() => review(warning)); }));
    } else {
      account.textContent = loginAvailable
        ? 'Sign in with OpenStreetMap to add it yourself, or send it as a public note for local mappers to add.'
        : 'Send it as a public note, and local mappers will add it to the map.';
    }
    render(element('p', '', 'Here’s what you’re adding:'), summary, ...notices, raw,
      ...(user ? [labelled('Describe your change', comment, 'Other mappers see this with your edit.')] : []), account, actions(...controls));
  }

  stopListening?.();
  stopListening = onSessionChange((message) => {
    if (message.type === 'failed') setStatus(message.error ?? 'Sign-in did not finish.');
    else if (step === 'review') {
      setStatus('');
      review(reviewWarning);
    }
  });
  render(element('p', 'muted', 'Loading…'));
  if (!dialog.open) dialog.showModal();
  loadPlaceTypes().then((loaded) => {
    types = loaded;
    chooseType();
  }, () => {
    render(element('p', '', 'Wayline couldn’t load the list of places. Check your connection and try again.'));
  });
}

/** Confirms a move: how far and which way, a check that it was seen in person, then one upload or a note. */
export function openMoveDialog(hooks: EditorHooks, place: PlaceToMove, point: Point) {
  const dialog = editorDialog();
  const head = element('div', 'dialog-head');
  const title = element('h2', '', 'Move ' + place.name);
  title.id = 'place-editor-title';
  head.append(title, iconAction('x', 'Close', () => dialog.close(), 'icon-button'));
  const banner = element('p', 'place-editor-test', 'Test server: what you save here is thrown away and never reaches the real map.');
  const body = element('div', 'contribute-body');
  const status = element('p', 'contribute-status');
  status.setAttribute('role', 'status');
  dialog.replaceChildren(head, ...(testServer ? [banner] : []), body, status);
  const setStatus = (text: string, link?: [string, string]) => {
    status.replaceChildren(text);
    if (link) status.append(' ', externalLink(link[0], link[1]));
  };
  const render = (...children: HTMLElement[]) => {
    body.replaceChildren(...children);
  };
  const row = (...controls: HTMLElement[]) => {
    const line = element('div', 'contribute-actions');
    line.append(...controls);
    return line;
  };
  const again = () => {
    dialog.close();
    startMovePlace(hooks, place);
  };
  let loaded: LoadedElement | undefined;
  let finished = false;

  function sendNote(from: Point, metres: number, control: HTMLButtonElement) {
    control.disabled = true;
    setStatus('Sending your note…');
    const text = `${place.name} is here, ${distanceText(metres)} ${direction(from, point)} of where the map shows it `
      + `(${featureUrl(place.feature)}). Seen in person by a visitor. Sent from Wayline.`;
    createNote(point, text).then(({ url }) => {
      finished = true;
      render(element('p', '', 'Thanks. Your note is on OpenStreetMap, where local mappers can move the place.'));
      setStatus('', url ? ['View your note', url] : undefined);
    }, (error: unknown) => {
      control.disabled = false;
      setStatus(error instanceof OsmError && (error.status === 401 || error.status === 403) && !signedInUser()
        ? 'OpenStreetMap needs you to sign in to leave notes.' : contributionError(error));
    });
  }

  function confirm() {
    if (finished) return;
    const from = (loaded && nodePoint(loaded)) ?? place.point;
    const metres = metresBetween(from, point);
    if (metres < moveMinimumMetres) {
      render(element('p', '', `The pin is where ${place.name} already is, so there’s nothing to move.`),
        row(button('Choose another spot', again, 'primary-button'), button('Close', () => dialog.close())));
      return;
    }
    const user = signedInUser();
    const movable = loaded !== undefined && nodePoint(loaded) !== undefined;
    const tooFar = metres > moveLimitMetres;
    const intro = element('p', '', `Move ${place.name} ${distanceText(metres)} ${direction(from, point)}, to where you put the pin?`);
    const notices: HTMLElement[] = [];
    if (tooFar) {
      notices.push(element('p', 'place-editor-warning',
        `That’s further than Wayline moves places. Send a note and a local mapper will check whether it moved or is a different ${place.name}.`));
    } else if (metres > moveWarnMetres) {
      notices.push(element('p', 'place-editor-warning',
        'That’s a long way. Make sure it’s the same place and not another branch, or a place that moved to a new address.'));
    }
    if (!movable && !tooFar) {
      notices.push(element('p', 'muted', `${place.name} is drawn as an outline on OpenStreetMap, so a local mapper needs to move it. Send a note with the right spot.`));
    }
    const survey = element('input');
    survey.type = 'checkbox';
    const surveyLabel = element('label', 'contribute-check');
    surveyLabel.append(survey, ' I’ve been there and seen where it is');
    const comment = element('input');
    comment.maxLength = 255;
    comment.required = true;
    comment.placeholder = `For example: moved ${place.name} to its entrance`;
    const controls: HTMLElement[] = [];
    if (user && movable && !tooFar) {
      const save = button('Save to OpenStreetMap', () => {
        if (!survey.checked) return setStatus('Wayline only moves places that you have seen yourself.');
        if (!comment.value.trim()) {
          comment.focus();
          return setStatus(commentNeeded);
        }
        save.disabled = true;
        setStatus('Saving to OpenStreetMap…');
        movePlace(loaded!, point, comment.value.trim(), true).then((result) => {
          finished = true;
          const where = testServer ? 'It’s moved on the OpenStreetMap test server.' : 'OpenStreetMap has the new spot now, and Wayline shows it after its next map update.';
          const thanks = element('p', '', `Thanks for fixing ${place.name}. ${where}`);
          render(thanks);
          void refreshPlace(place.feature, { show: true }).then((shown) => {
            if (shown) thanks.textContent = `Thanks for fixing ${place.name}. OpenStreetMap and its page here have the new spot, and the map follows with its next update.`;
          });
          setStatus('', ['View your change', result.url]);
        }, (error: unknown) => {
          save.disabled = false;
          setStatus(contributionError(error));
        });
      }, 'primary-button');
      controls.push(save);
    } else if (!user && movable && !tooFar && loginAvailable) {
      const signInButton = button('Sign in with OpenStreetMap', () => {
        signIn().catch((error: unknown) => setStatus(contributionError(error)));
        setStatus('Finish signing in in the OpenStreetMap window.');
      }, 'primary-button');
      signInButton.prepend(osmButtonLogo());
      controls.push(signInButton);
    }
    if (notesEnabled && (!user || !movable || tooFar)) {
      const note = button('Send a note instead', () => {
        if (!survey.checked) return setStatus('Wayline only reports places that you have seen yourself.');
        sendNote(from, metres, note);
      }, controls.length ? 'text-button' : 'primary-button');
      controls.push(note);
    }
    controls.push(button('Choose another spot', again));
    const showComment = user && movable && !tooFar;
    render(intro, ...notices, surveyLabel,
      ...(showComment ? [labelled('Describe your change', comment, 'Other mappers see this with your edit.')] : []),
      element('p', 'muted', showComment ? `It will be saved publicly under your OpenStreetMap account, ${user.name}.`
        : 'Notes are public. Local mappers read them and fix the map.'),
      row(...controls));
  }

  stopListening?.();
  stopListening = onSessionChange((message) => {
    if (message.type === 'failed') setStatus(message.error ?? 'Sign-in did not finish.');
    else {
      setStatus('');
      confirm();
    }
  });
  render(element('p', 'muted', 'Loading the place from OpenStreetMap…'));
  if (!dialog.open) dialog.showModal();
  loadElement(place.feature).then((result) => {
    loaded = result;
    confirm();
  }, (error: unknown) => {
    render(element('p', '', contributionError(error)), row(button('Close', () => dialog.close())));
  });
}
