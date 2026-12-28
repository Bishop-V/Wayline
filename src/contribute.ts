// Place page contributions: when a place was last checked, "Suggest an edit", and one quiet question.
// Everything goes to OpenStreetMap: tag edits for signed-in people, public Notes for everyone else.
import {
  contributionError, contributionsEnabled, createNote, editorUrl, featureUrl, loadElement, loginAvailable, movePlacesEnabled,
  noteFormUrl, notesEnabled, osmWebsite, OsmError, onSessionChange, placeQuestionsEnabled, saveTags, signedInUser, signIn, signOut, staleAfterDays,
  tagDifferences,
} from './osm-api';
import type { LoadedElement, Point, TagChanges, TagDifference } from './osm-api';
import type * as HoursModule from './hours-editor';
import { loadPlaceTypes, typeForTags } from './place-types';
import type { PlaceTypes } from './place-types';
import {
  answered, currentAnswers, questionChanges, questionControl, questionLabels, questionValueText, select,
} from './type-questions';
import { isBusiness, osmFeature } from './places';
import type { Place } from './places';
import { osmButtonLogo } from './osm-logo';
import { refreshPlace } from './place-refresh';
import { action, element, externalLink, icon, iconAction } from './ui';
import type * as PhoneModule from './phone';

type Answer = 'dismissed' | 'answered';
type Question = { id: string; text: string; choices: [label: string, run: () => void][] };
type Field = {
  label: string; keys: string[]; type?: string; hint?: string; options?: [string, string][]; list?: boolean;
  /** Shows the field only for places whose tags pass, such as a menu link for places that serve food. */
  when?: (tags: Record<string, string>) => boolean;
  /** For a link, what to say when it isn't a full web address. */
  urlProblem?: string;
};
const servesFoodOrDrink = new Set(['restaurant', 'cafe', 'fast_food', 'bar', 'pub', 'food_court', 'ice_cream', 'biergarten']);

const answersKey = 'wayline-place-questions';
let moveHandler: ((place: Place, feature: string) => void) | undefined;

/** Lets the app offer "Fix where it is on the map", which needs the map to move the pin. */
export function onMovePlace(handler: (place: Place, feature: string) => void) {
  moveHandler = handler;
}
const fields: Field[] = [
  { label: 'Name', keys: ['name'] },
  { label: 'Other names', keys: ['alt_name'], list: true },
  { label: 'Opening hours', keys: ['opening_hours'] },
  { label: 'Phone', keys: ['contact:phone', 'phone'], type: 'tel' },
  { label: 'Website', keys: ['contact:website', 'website'], type: 'url', urlProblem: 'Enter the full website address, starting with https://' },
  {
    label: 'Menu', keys: ['website:menu'], type: 'url', hint: 'A link to the menu on the place’s own website',
    when: (tags) => servesFoodOrDrink.has(tags.amenity ?? ''), urlProblem: 'Enter the full menu address, starting with https://',
  },
  { label: 'Step-free entry', keys: ['wheelchair'], options: [['', 'Not known'], ['yes', 'Yes'], ['limited', 'Partly'], ['no', 'No']] },
];
const keyLabels: Record<string, string> = { check_date: 'Last checked' };
for (const field of fields) for (const key of field.keys) keyLabels[key] = field.label;
const accessLabels: Record<string, string> = { yes: 'step-free entry', limited: 'partly step-free entry', no: 'no step-free entry' };
const inPersonRule = 'Add what you know firsthand, or what the place itself publishes, like its own website or signs. Please don’t copy from other maps or directories, such as Google Maps.';

export function today(now = new Date()) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

function parseDate(value?: string) {
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value ?? '');
  return match ? { time: Date.UTC(+match[1], +match[2] - 1, match[3] ? +match[3] : 1), day: Boolean(match[3]) } : undefined;
}

export function formatPlaceDate(value: string) {
  const date = parseDate(value);
  if (!date) return value;
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: date.day ? 'numeric' : undefined, timeZone: 'UTC' })
    .format(date.time);
}

/** The newest sign that someone looked at the place: a check date, or failing that the last edit. */
export function freshness(place: Pick<Place, 'checkDate' | 'lastEdited'>) {
  const dates = [place.checkDate, place.lastEdited].map(parseDate).filter((date) => date !== undefined);
  return dates.length ? Math.max(...dates.map(({ time }) => time)) : undefined;
}

export function isStale(place: Pick<Place, 'checkDate' | 'lastEdited'>, now = Date.now()) {
  const time = freshness(place);
  // Places without any date come from older data downloads, so they are not asked about.
  return time !== undefined && now - time > staleAfterDays * 86_400_000;
}

function readAnswers(): Record<string, Answer> {
  try { return JSON.parse(localStorage.getItem(answersKey) ?? '{}') as Record<string, Answer>; } catch { return {}; }
}

function rememberAnswer(feature: string, answer: Answer) {
  const answers = readAnswers();
  delete answers[feature];
  answers[feature] = answer;
  const entries = Object.entries(answers);
  try { localStorage.setItem(answersKey, JSON.stringify(Object.fromEntries(entries.slice(-2000)))); } catch { /* Private mode. */ }
}

function noteText(place: Place, feature: string, report: string) {
  return `${report.trim()}\n\nPlace: ${place.name} (${featureUrl(feature)})\nSent from Wayline by a visitor on ${today()}.`;
}

/** Picks at most one question for a place, or none once the person has answered or dismissed one there. */
export function pickQuestion(place: Place, now = Date.now()) {
  const feature = osmFeature(place);
  if (!contributionsEnabled || !feature || readAnswers()[feature]) return;
  const business = isBusiness(place);
  if (business && isStale(place, now)) return 'open' as const;
  if (business && !place.wheelchair) return 'wheelchair' as const;
  if (business && !place.openingHours) return 'hours' as const;
}

export function button(text: string, click: () => void, className = 'place-question-choice') {
  const control = element('button', className, text);
  control.type = 'button';
  control.addEventListener('click', click);
  return control;
}

function renderQuestion(line: HTMLElement, place: Place, feature: string, openDialog: (view: 'edit' | 'note', note?: string) => void) {
  const kind = pickQuestion(place);
  if (!kind) {
    line.remove();
    return;
  }
  const finish = (text: string, link?: [string, string]) => {
    rememberAnswer(feature, 'answered');
    line.replaceChildren(element('span', '', text));
    if (link) line.append(' ', externalLink(link[0], link[1]));
  };
  const working = (text: string) => line.replaceChildren(element('span', '', text));
  const fail = (error: unknown, retry: () => void) => {
    line.replaceChildren(element('span', '', contributionError(error) + ' '), button('Try again', retry));
  };
  const confirm = (text: string, label: string, run: () => void) => {
    line.replaceChildren(element('span', '', text + ' '), button(label, run), button('Cancel', () => renderQuestion(line, place, feature, openDialog)));
  };
  const sendNote = (report: string) => confirm(
    'Leave a public note so local mappers can update OpenStreetMap?', 'Send note', function send() {
      working('Sending your note…');
      createNote(place.point, noteText(place, feature, report))
        .then(({ url }) => finish('Thanks. Local mappers can now see your note.', url ? ['View note', url] : undefined))
        .catch((error: unknown) => {
          if (error instanceof OsmError && (error.status === 401 || error.status === 403) && !signedInUser()) {
            finish('OpenStreetMap needs you to sign in to leave notes.', ['Open the note form', noteFormUrl(place.point)]);
          } else fail(error, send);
        });
    });
  const saveTag = (changes: TagChanges, describe: string, comment: string, onlyIfMissing: string | undefined) => {
    const user = signedInUser();
    if (!user) return;
    confirm(`Save ${describe} to OpenStreetMap as ${user.name}?`, 'Save', function save() {
      working('Saving to OpenStreetMap…');
      loadElement(feature).then((loaded) => {
        if (onlyIfMissing && loaded.tags[onlyIfMissing]) return { changed: false as const };
        return saveTags(loaded, changes, comment, true);
      }).then((result) => {
        finish(result.changed ? 'Thanks. Your answer is on OpenStreetMap.' : 'Someone already added this. Thanks!',
          result.changed ? ['View change', result.url] : undefined);
        // Without showing the page again, which would take the thanks away.
        if (result.changed) void refreshPlace(feature);
      })
        .catch((error: unknown) => fail(error, save));
    });
  };
  const offerSignIn = (text: string) => {
    rememberAnswer(feature, 'answered');
    line.replaceChildren(element('span', '', text + ' '));
    if (loginAvailable) line.append(button('Sign in to OpenStreetMap', () => { void signIn().catch(() => {}); }));
  };

  const question: Question = kind === 'open' ? {
    id: 'open',
    text: `Is ${place.name} still open?`,
    choices: [
      ['Yes', () => signedInUser()
        ? saveTag({ check_date: today() }, 'today as the last time it was checked', `Confirm ${place.name} is open`, undefined)
        : offerSignIn(loginAvailable ? 'Thanks! Sign in to save that for everyone.' : 'Thanks!')],
      ['No, it closed', () => notesEnabled ? sendNote(`${place.name} has closed.`) : finish('Thanks!')],
    ],
  } : kind === 'wheelchair' ? {
    id: 'wheelchair',
    text: `Can you get into ${place.name} without steps?`,
    choices: (['yes', 'limited', 'no'] as const).map((value) => [{ yes: 'Yes', limited: 'Partly', no: 'No' }[value], () => {
      if (signedInUser()) saveTag({ wheelchair: value }, accessLabels[value], `Add step-free access for ${place.name}`, 'wheelchair');
      else if (notesEnabled) sendNote(`Wheelchair access: ${accessLabels[value]}.`);
      else finish('Thanks!');
    }]),
  } : {
    id: 'hours',
    text: `Know when ${place.name} is open?`,
    choices: [['Add hours', () => openDialog(signedInUser() ? 'edit' : 'note', 'Opening hours: ')]],
  };

  const text = element('span', 'place-question-text', question.text);
  line.dataset.question = question.id;
  line.replaceChildren(text, ...question.choices.map(([label, run]) => button(label, run)),
    iconAction('x', 'Don’t ask about this place again', () => {
      rememberAnswer(feature, 'dismissed');
      line.remove();
    }, 'icon-button place-question-dismiss'));
}

let dialog: HTMLDialogElement | undefined;
let stopListening: (() => void) | undefined;

function contributionDialog() {
  if (dialog) {
    if (!dialog.isConnected) document.body.append(dialog);
    return dialog;
  }
  dialog = element('dialog', 'contribute-dialog');
  dialog.setAttribute('aria-labelledby', 'contribute-title');
  dialog.addEventListener('close', () => {
    stopListening?.();
    stopListening = undefined;
  });
  document.body.append(dialog);
  return dialog;
}

export function labelled(label: string, control: HTMLElement, hint?: string) {
  const wrapper = element('label', 'contribute-field');
  wrapper.append(element('span', '', label), control);
  if (hint) wrapper.append(element('small', 'muted', hint));
  return wrapper;
}

function splitNames(value: string) {
  return value.split(';').map((name) => name.trim()).filter(Boolean);
}

const nameKinds: [key: string, label: string, hint: string][] = [
  ['alt_name', 'Also known as', 'Another name people use for it.'],
  ['short_name', 'Short name', 'A shorter form, like initials.'],
  ['loc_name', 'Local nickname', 'What people nearby call it.'],
  ['official_name', 'Official name', 'The full legal or formal name.'],
  ['old_name', 'Former name', 'A name it used to have.'],
];
for (const [key, label] of nameKinds) keyLabels[key] = label;

/** Other names, one row each: what kind of name it is and the name itself. Written to the matching OpenStreetMap tags. */
function namesEditor(tags: Record<string, string>) {
  const field = element('fieldset', 'contribute-field names-editor');
  const rows = element('div', 'names-list');
  const add = element('button', 'text-button names-add', 'Add another name');
  add.type = 'button';
  field.append(element('legend', '', 'Other names'), rows, add);
  const addRow = (kind = 'alt_name', value = '') => {
    const row = element('div', 'names-row');
    const select = element('select', 'names-kind');
    select.setAttribute('aria-label', 'Kind of name');
    for (const [key, label] of nameKinds) {
      const option = element('option', '', label);
      option.value = key;
      select.append(option);
    }
    select.value = kind;
    const input = element('input');
    input.maxLength = 255;
    input.autocomplete = 'off';
    input.value = value;
    const hint = element('small', 'muted names-hint');
    const describe = () => {
      const [, label, text] = nameKinds.find(([key]) => key === select.value)!;
      hint.textContent = text;
      input.setAttribute('aria-label', label);
    };
    select.addEventListener('change', describe);
    describe();
    const remove = iconAction('x', 'Remove this name', () => {
      row.remove();
      rows.querySelector<HTMLElement>('.names-kind')?.focus();
      if (!rows.childElementCount) add.focus();
    }, 'icon-button names-remove');
    row.append(select, input, remove, hint);
    rows.append(row);
    return select;
  };
  for (const [key] of nameKinds) for (const name of splitNames(tags[key] ?? '')) addRow(key, name);
  add.addEventListener('click', () => addRow().focus());
  // Semicolons separate names in OpenStreetMap, so each row's text is split the same way.
  const read = (key: string) => () => {
    const current = [...rows.querySelectorAll('.names-row')]
      .filter((row) => row.querySelector('select')!.value === key)
      .flatMap((row) => splitNames(row.querySelector('input')!.value));
    const original = tags[key] ?? '';
    return current.join(';') === splitNames(original).join(';') ? original : current.join(';');
  };
  return { element: field, values: nameKinds.map(([key]) => [key, read(key)] as [string, () => string]) };
}

function differenceList(differences: TagDifference[], labels: Record<string, string> = keyLabels,
  text: (key: string, value: string) => string = (_key, value) => value) {
  const list = element('ul', 'contribute-changes');
  for (const { key, from, to } of differences) {
    const item = element('li');
    const before = from === undefined ? undefined : text(key, from);
    const after = to === undefined ? undefined : text(key, to);
    item.append(element('strong', '', labels[key] ?? keyLabels[key] ?? key), element('span', '', before === undefined ? 'Added: ' + after
      : after === undefined ? 'Removed: ' + before : `${before} → ${after}`));
    list.append(item);
  }
  return list;
}

export function openContribution(place: Place, view: 'home' | 'edit' | 'note' = 'home', noteStart = '', focusKey?: 'opening_hours') {
  const feature = osmFeature(place);
  if (!contributionsEnabled || !feature) return;
  const modal = contributionDialog();
  const head = element('div', 'dialog-head');
  const title = element('h2', '', 'Improve ' + place.name);
  title.id = 'contribute-title';
  const close = iconAction('x', 'Close', () => modal.close(), 'icon-button');
  head.append(title, close);
  const body = element('div', 'contribute-body');
  const status = element('p', 'contribute-status');
  status.setAttribute('role', 'status');
  modal.replaceChildren(head, body, status);
  const setStatus = (text: string, link?: [string, string]) => {
    status.replaceChildren(text);
    if (link) status.append(' ', externalLink(link[0], link[1]));
  };

  function account() {
    const line = element('p', 'contribute-account');
    const user = signedInUser();
    if (user) {
      line.append(`Signed in to OpenStreetMap as ${user.name}. `,
        button('Sign out', () => { void signOut().then(() => show('home')); }, 'text-button'));
    } else if (loginAvailable) {
      const signInButton = button('Sign in with OpenStreetMap', () => {
        signIn().catch((error: unknown) => setStatus(contributionError(error)));
        setStatus('Finish signing in in the OpenStreetMap window.');
      }, 'primary-button');
      signInButton.prepend(osmButtonLogo());
      line.append(signInButton, ' to edit details yourself.');
    }
    return line;
  }

  function home() {
    const intro = element('p', '', 'Wayline’s place details come from OpenStreetMap, the map anyone can edit. What you add is public.');
    const choices = element('div', 'contribute-choices');
    if (signedInUser()) choices.append(action('Edit details', 'pencil', () => show('edit')));
    if (movePlacesEnabled && moveHandler) {
      choices.append(action('Fix where it is on the map', 'map-pin', () => {
        modal.close();
        moveHandler?.(place, feature!);
      }));
    }
    if (notesEnabled) choices.append(action('Report a problem', 'message-square-warning', () => show('note')));
    const editor = externalLink('Open in the OpenStreetMap editor', editorUrl(feature!));
    editor.className = 'osm-link';
    editor.append(icon('external-link'));
    body.replaceChildren(intro, account(), choices, editor);
  }

  function note(start = '') {
    const text = element('textarea');
    text.rows = 4;
    text.maxLength = 1800;
    text.required = true;
    text.value = start;
    text.placeholder = 'For example: it moved next door, or it now closes at 9 PM.';
    const user = signedInUser();
    const privacy = element('p', 'muted', user
      ? `Your note will be public and show your OpenStreetMap name, ${user.name}.`
      : 'Your note will be public. It won’t include your name.');
    const form = element('form', 'contribute-form');
    const send = element('button', 'primary-button', 'Send note');
    send.type = 'submit';
    form.append(labelled('What’s wrong or missing?', text), privacy, element('p', 'muted', inPersonRule),
      actions(send, button('Back', () => show('home'), 'text-button')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!text.value.trim()) return;
      send.disabled = true;
      setStatus('Sending your note…');
      createNote(place.point, noteText(place, feature!, text.value))
        .then(({ url }) => {
          rememberAnswer(feature!, 'answered');
          body.replaceChildren(element('p', '', 'Thanks. Your note is on OpenStreetMap for local mappers to review.'));
          setStatus('', url ? ['View your note', url] : undefined);
        })
        .catch((error: unknown) => {
          send.disabled = false;
          if (error instanceof OsmError && (error.status === 401 || error.status === 403) && !signedInUser()) {
            setStatus('OpenStreetMap needs you to sign in to leave notes.', ['Open the note form', noteFormUrl(place.point)]);
          } else setStatus(contributionError(error));
        });
    });
    body.replaceChildren(form);
    text.focus();
  }

  function actions(...controls: HTMLElement[]) {
    const row = element('div', 'contribute-actions');
    row.append(...controls);
    return row;
  }

  function edit() {
    body.replaceChildren(element('p', 'muted', 'Loading the current details from OpenStreetMap…'));
    const types = placeQuestionsEnabled ? loadPlaceTypes().catch(() => undefined) : Promise.resolve(undefined);
    // Phone numbers are tidied into the format OpenStreetMap uses in the place's country, so that code loads here,
    // as the opening hours editor does: neither is part of what the app downloads before it starts.
    Promise.all([loadElement(feature!), types, import('./phone'), import('./hours-editor')]).then(([loaded, placeTypes, phones, hoursCode]) => {
      phone = phones;
      hoursModule = hoursCode;
      editForm(loaded, placeTypes);
    }, (error: unknown) => {
      body.replaceChildren(element('p', '', contributionError(error)), actions(button('Back', () => show('home'), 'text-button')));
    });
  }

  let phone: typeof PhoneModule | undefined;
  let hoursModule: typeof HoursModule | undefined;

  function editForm(loaded: LoadedElement, placeTypes?: PlaceTypes) {
    const form = element('form', 'contribute-form');
    const country = phone?.countryAt(place.point);
    const phoneChecks: (() => PhoneModule.PhoneResult)[] = [];
    const type = placeTypes && typeForTags(placeTypes, loaded.tags);
    const labels = placeTypes && type ? { ...keyLabels, ...questionLabels(placeTypes, type) } : keyLabels;
    const inputs: [key: string, read: () => string][] = [];
    let first: HTMLElement | undefined;
    let hours: ReturnType<typeof HoursModule.hoursEditor> | undefined;
    const urlChecks: [key: string, problem: string][] = [];
    for (const field of fields) {
      if (field.when && !field.when(loaded.tags)) continue;
      const key = field.keys.find((candidate) => loaded.tags[candidate] !== undefined) ?? field.keys.at(-1)!;
      if (key === 'opening_hours') {
        const editor = hoursModule!.hoursEditor(loaded.tags[key] ?? '');
        hours = editor;
        inputs.push([key, editor.value]);
        form.append(editor.element);
        continue;
      }
      if (field.list) {
        const editor = namesEditor(loaded.tags);
        inputs.push(...editor.values);
        form.append(editor.element);
        continue;
      }
      let control: HTMLInputElement | HTMLSelectElement;
      if (field.options) {
        control = element('select');
        const choices = [...field.options];
        if (loaded.tags[key] && !choices.some(([value]) => value === loaded.tags[key])) choices.push([loaded.tags[key], loaded.tags[key]]);
        for (const [value, label] of choices) {
          const option = element('option', '', label);
          option.value = value;
          control.append(option);
        }
      } else {
        control = element('input');
        control.type = field.type ?? 'text';
        control.maxLength = 255;
        control.autocomplete = 'off';
        if (key === 'name') control.required = true;
      }
      control.value = loaded.tags[key] ?? '';
      if (field.urlProblem) urlChecks.push([key, field.urlProblem]);
      const input = control;
      inputs.push([key, () => input.value]);
      first ??= control;
      const wrapper = labelled(field.label, control, field.hint);
      if (phone && field.type === 'tel') {
        const box = phone.phoneBox(input as HTMLInputElement, country, loaded.tags[key] ?? '');
        phoneChecks.push(box.check);
        wrapper.append(box.message);
      }
      form.append(wrapper);
    }
    const answerReads: (() => TagChanges)[] = [];
    if (placeTypes && type) {
      const answers = currentAnswers(placeTypes, type, loaded.tags);
      const known = (id: string) => placeTypes.fields[id] !== undefined;
      const more = (type.more ?? []).filter(known);
      // Details the place already has show as questions, so they can be changed; the rest wait under "Add a detail".
      const shown = [...(type.fields ?? []).filter(known), ...more.filter((id) => answered(placeTypes.fields[id], loaded.tags))];
      const offered = more.filter((id) => !shown.includes(id));
      const ask = (id: string, before?: HTMLElement) => {
        const question = placeTypes.fields[id];
        const [control, read] = questionControl(question, answers[id]);
        if (before) form.insertBefore(control, before);
        else form.append(control);
        answerReads.push(() => questionChanges(question, read(), loaded.tags));
        return control;
      };
      if (shown.length || offered.length) form.append(element('p', 'place-editor-kind', 'More about this ' + type.name.toLowerCase()));
      for (const id of shown) ask(id);
      if (offered.length) {
        const picker = select([['', 'Choose a detail'], ...offered.map((id): [string, string] => [id, placeTypes.fields[id].label])]);
        const adder = labelled('Add a detail', picker);
        form.append(adder);
        picker.addEventListener('change', () => {
          const id = picker.value;
          if (!id) return;
          ask(id, adder).querySelector<HTMLElement>('select, input')?.focus();
          [...picker.options].find((option) => option.value === id)?.remove();
          picker.value = '';
          adder.hidden = picker.options.length <= 1;
        });
      }
    }
    // Other mappers read this with the edit, so the person writes it themselves; it starts empty.
    const comment = element('input');
    comment.maxLength = 255;
    comment.required = true;
    comment.placeholder = 'For example: added the phone number from the sign on the door';
    const review = element('button', 'primary-button', 'Review changes');
    review.type = 'submit';
    form.append(labelled('Describe your change', comment), element('p', 'muted', inPersonRule),
      actions(review, button('Back', () => show('home'), 'text-button')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const problem = hours?.problem();
      if (problem) {
        setStatus(problem);
        return;
      }
      for (const check of phoneChecks) {
        const result = check();
        if (result.problem !== undefined) {
          setStatus(result.problem);
          return;
        }
      }
      let changes: TagChanges = Object.fromEntries(inputs.map(([key, read]) => [key, read().trim() || null]));
      for (const read of answerReads) Object.assign(changes, read());
      for (const [key, problem] of urlChecks) {
        const link = inputs.find(([candidate]) => candidate === key)?.[1]().trim();
        if (link && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(link)) {
          setStatus(problem);
          return;
        }
      }
      // Every phone tag that changed is saved in the regional format, whichever box it came from.
      const checked = phone!.normalizePhoneTags(changes, loaded.tags, place.point);
      const phoneProblem = Object.values(checked.problems)[0];
      if (phoneProblem) {
        setStatus(phoneProblem);
        return;
      }
      changes = checked.tags;
      const differences = tagDifferences(loaded.tags, changes);
      if (!differences.length) {
        setStatus('Nothing has changed yet.');
        return;
      }
      if (!comment.value.trim()) {
        setStatus('Describe your change in your own words. Other mappers see it with your edit.');
        comment.focus();
        return;
      }
      setStatus('');
      confirmEdit(loaded, changes, differences, comment.value.trim(), labels, () => {
        // The same form, with everything typed into it.
        setStatus('');
        body.replaceChildren(form);
        review.focus();
      }, placeTypes);
    });
    body.replaceChildren(form);
    if (focusKey === 'opening_hours' && hours) {
      // Suggest new hours opens the form at the hours, as on Google Maps.
      hours.element.scrollIntoView?.({ block: 'center' });
      hours.element.querySelector<HTMLElement>('input, select, button, textarea')?.focus();
    } else first?.focus();
  }

  function confirmEdit(loaded: LoadedElement, changes: TagChanges, differences: TagDifference[], comment: string,
    labels: Record<string, string>, back: () => void, placeTypes?: PlaceTypes) {
    const type = placeTypes && typeForTags(placeTypes, loaded.tags);
    const valueText = placeTypes && type ? questionValueText(placeTypes, type) : undefined;
    const save = button('Save to OpenStreetMap', () => {
      save.disabled = true;
      setStatus('Saving to OpenStreetMap…');
      saveTags(loaded, changes, comment, false).then((result) => {
        rememberAnswer(feature!, 'answered');
        const saved = element('p', '', 'Saved. OpenStreetMap has your change now, and Wayline shows it after its next map update.');
        body.replaceChildren(saved);
        if (result.changed) void refreshPlace(feature!, { show: true }).then((shown) => {
          if (shown) saved.textContent = `Saved. Your change is on OpenStreetMap and on ${place.name}’s page here.`;
        });
        setStatus('', result.changed ? ['View your change', result.url] : undefined);
      }, (error: unknown) => {
        save.disabled = false;
        setStatus(contributionError(error));
      });
    }, 'primary-button');
    const user = signedInUser();
    body.replaceChildren(element('p', '', `These changes will be saved publicly under your OpenStreetMap account${user ? ', ' + user.name : ''}:`),
      differenceList(differences, labels, (key, value) => key === 'alt_name' ? splitNames(value).join(', ') : valueText?.(key, value) ?? value), actions(save, button('Back', back, 'text-button')));
  }

  function show(next: 'home' | 'edit' | 'note', start = '') {
    setStatus('');
    if (next === 'edit' && signedInUser()) edit();
    else if (next === 'note' && notesEnabled) note(start);
    else home();
  }

  stopListening?.();
  stopListening = onSessionChange((message) => {
    if (message.type === 'failed') setStatus(message.error ?? 'Sign-in did not finish.');
    else show('home');
  });
  show(view, noteStart);
  if (!modal.open) modal.showModal();
}

const problemKinds = [
  'Something is missing from the map',
  'A road or path is wrong',
  'A name or label is wrong',
  'Something here no longer exists',
  'Something else',
];

/** Where a point is on openstreetmap.org, for a note about somewhere that is not one mapped place. */
export function locationNoteText([lon, lat]: Point, kind: string, details: string, now = new Date()) {
  const where = `${lat.toFixed(6)}, ${lon.toFixed(6)} (${osmWebsite}/#map=19/${lat.toFixed(6)}/${lon.toFixed(6)})`;
  return `${kind}: ${details.trim()}\n\nLocation: ${where}\nSent from Wayline by a visitor on ${today(now)}.`;
}

type SetStatus = (text: string, link?: [string, string]) => void;

/** The contribution dialog with a title, ready for a form that sends a note about a spot. */
export function noteDialog(heading: string) {
  const modal = contributionDialog();
  const head = element('div', 'dialog-head');
  const title = element('h2', '', heading);
  title.id = 'contribute-title';
  head.append(title, iconAction('x', 'Close', () => modal.close(), 'icon-button'));
  const body = element('div', 'contribute-body');
  const status = element('p', 'contribute-status');
  status.setAttribute('role', 'status');
  modal.replaceChildren(head, body, status);
  const setStatus: SetStatus = (text, link) => {
    status.replaceChildren(text);
    if (link) status.append(' ', externalLink(link[0], link[1]));
  };
  stopListening?.();
  stopListening = undefined;
  return { modal, body, setStatus };
}

export const noteThanks = 'Thanks. Your note is on OpenStreetMap for local mappers to review.';

/** Who can see a note, and the name on it. */
export function notePrivacy() {
  const user = signedInUser();
  return user ? `Your note will be public and show your OpenStreetMap name, ${user.name}.`
    : 'Your note will be public. It won’t include your name.';
}

/** Sends a note about a spot, and says what happened. */
export function sendNote(point: Point, text: string, send: HTMLButtonElement, setStatus: SetStatus, sent: (url?: string) => void) {
  send.disabled = true;
  setStatus('Sending your note…');
  createNote(point, text)
    .then(({ url }) => sent(url))
    .catch((error: unknown) => {
      send.disabled = false;
      if (error instanceof OsmError && (error.status === 401 || error.status === 403) && !signedInUser()) {
        setStatus('OpenStreetMap needs you to sign in to leave notes.', ['Open the note form', noteFormUrl(point)]);
      } else setStatus(contributionError(error));
    });
}

/**
 * "Report a data problem" for a spot on the map, like Google Maps' menu item. The report becomes a public
 * OpenStreetMap Note at that spot, which local mappers review. Without Notes it opens OpenStreetMap's own note form.
 */
export function reportProblemAt(point: Point) {
  if (!contributionsEnabled || !notesEnabled) {
    window.open(noteFormUrl(point), '_blank', 'noopener');
    return;
  }
  const { modal, body, setStatus } = noteDialog('Report a data problem');
  const kind = element('select');
  kind.append(...problemKinds.map((label) => element('option', '', label)));
  const text = element('textarea');
  text.rows = 4;
  text.maxLength = 1800;
  text.required = true;
  text.placeholder = 'For example: this footpath is closed, or the shop here is now a café.';
  const privacy = element('p', 'muted', notePrivacy());
  const form = element('form', 'contribute-form');
  const send = element('button', 'primary-button', 'Send note');
  send.type = 'submit';
  const row = element('div', 'contribute-actions');
  row.append(send, button('Cancel', () => modal.close(), 'text-button'));
  form.append(
    element('p', '', 'Tell local OpenStreetMap mappers what’s wrong at this spot. Wayline’s map comes from OpenStreetMap.'),
    labelled('What kind of problem?', kind), labelled('What’s wrong?', text), privacy, element('p', 'muted', inPersonRule), row);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!text.value.trim()) return;
    sendNote(point, locationNoteText(point, kind.value, text.value), send, setStatus, (url) => {
      body.replaceChildren(element('p', '', noteThanks));
      setStatus('', url ? ['View your note', url] : undefined);
    });
  });
  body.replaceChildren(form);
  if (!modal.open) modal.showModal();
  kind.focus();
}

/** Adds "last checked", "Suggest an edit" and the quiet question to a place's Overview. */
export function renderPlaceContribution(panel: HTMLElement, place: Place) {
  const feature = osmFeature(place);
  if (!contributionsEnabled || !feature) return;
  const list = element('ul', 'detail-info place-contribution');
  const checked = place.checkDate ? 'Last checked ' + formatPlaceDate(place.checkDate)
    : place.lastEdited ? 'Last updated on OpenStreetMap ' + formatPlaceDate(place.lastEdited) : undefined;
  if (checked) {
    const row = element('li', 'detail-info-row place-checked');
    row.append(icon('history'), element('span', '', checked));
    list.append(row);
  }
  const row = element('li', 'detail-info-row place-suggest-row');
  const suggest = button('Suggest an edit', () => openContribution(place), 'place-suggest-edit');
  suggest.prepend(icon('pencil'));
  row.append(suggest);
  list.append(row);
  panel.append(list);
  const line = element('p', 'place-question');
  panel.append(line);
  renderQuestion(line, place, feature, (view, note) => openContribution(place, view, note));
}
